// SPDX-License-Identifier: Apache-2.0
// `pnpm ac bedrock-logging [--enable]`: ACP checks agents' model usage against Amazon Bedrock's model invocation
// logs. This shows the region's logging configuration and, with --enable and confirmation, points it at the
// installation's log bucket with METADATA ONLY (no prompt, response, image, embedding or video data). The setting is
// account-wide per region, so enabling replaces any existing configuration; the command says so before asking.
import { GetModelInvocationLoggingConfigurationCommand, PutModelInvocationLoggingConfigurationCommand } from '@aws-sdk/client-bedrock';
import { bedrockLogBucketName } from '@acp/contracts';
import { evaluateLoggingConfig } from '@acp/aws-adapters';
import { requireRegion, type ParsedCommand } from './lib/args';
import { assertNotRoot, callerIdentity, type AwsClients } from './lib/aws';
import { CliError, confirm } from './lib/io';
import type { Deps } from './lib/context';

export interface LoggingCheck {
  ok: boolean;
  bucket: string;
  detail: string;
}

export async function checkBedrockLogging(aws: AwsClients, name: string, account: string): Promise<LoggingCheck> {
  const bucket = bedrockLogBucketName(name, account, aws.region);
  if (!aws.bedrock) return { ok: false, bucket, detail: 'Bedrock client unavailable' };
  const out = await aws.bedrock.send(new GetModelInvocationLoggingConfigurationCommand({}));
  const s = evaluateLoggingConfig(out?.loggingConfig, bucket);
  return { ok: s.enabled && s.deliveredToAcp && !s.contentDelivery, bucket, detail: s.detail };
}

export async function runBedrockLogging(deps: Deps, p: ParsedCommand): Promise<boolean> {
  const region = requireRegion(p);
  const aws = deps.aws(region, p.common.profile);
  const id = await callerIdentity(aws);
  assertNotRoot(id);
  const before = await checkBedrockLogging(aws, p.common.name, id.account);
  deps.io.log(`${before.ok ? 'ok  ' : 'FAIL'} Bedrock model invocation logging in ${region}: ${before.detail}`);
  if (before.ok || !p.values.enable) {
    if (!before.ok) deps.io.log('Run again with --enable to deliver metadata-only logs to the installation (needed for "managed" model coverage).');
    return before.ok;
  }
  deps.io.log(
    [
      '',
      `This sets the ACCOUNT-WIDE model invocation logging for ${region} (account ${id.account}):`,
      `  destination: s3://${before.bucket} (created by the application stack; only Bedrock in this account may write)`,
      '  content: none (text, image, embedding and video delivery off). Records keep the caller role, model and token counts.',
      'Any existing logging configuration in this region is replaced. Other teams using it would lose their destination.',
    ].join('\n'),
  );
  if (!(await confirm(deps.io, 'Apply this logging configuration?', p.common.yes))) throw new CliError('Cancelled; nothing was changed.');
  await aws.bedrock!.send(
    new PutModelInvocationLoggingConfigurationCommand({
      loggingConfig: { s3Config: { bucketName: before.bucket }, textDataDeliveryEnabled: false, imageDataDeliveryEnabled: false, embeddingDataDeliveryEnabled: false, videoDataDeliveryEnabled: false },
    }),
  );
  const after = await checkBedrockLogging(aws, p.common.name, id.account);
  deps.io.log(`${after.ok ? 'ok  ' : 'FAIL'} Bedrock model invocation logging in ${region}: ${after.detail}`);
  return after.ok;
}
