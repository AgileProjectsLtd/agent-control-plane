// SPDX-License-Identifier: Apache-2.0
// Console: private S3 origin behind CloudFront (origin access control), security headers,
// SPA routing, and the Cognito app client (authorization code + PKCE, no client secret).
// The runtime /config.json is written by the application stack (it needs the API URL).
import { existsSync } from 'node:fs';
import { Aws, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import type { Construct } from 'constructs';
import { OUTPUTS } from '@acp/contracts';

export interface ConsoleStackProps extends StackProps {
  installationName: string;
  userPool: cognito.IUserPool;
  /** Built console assets (apps/console/dist). A placeholder page is deployed if absent. */
  consoleAssetDir: string;
  /** Optional customer domain; the ACM certificate must be in us-east-1 for CloudFront. */
  domainName?: string;
  certificateArn?: string;
  /**
   * Adds an app client for scripted test users. It allows only
   * ADMIN_USER_PASSWORD_AUTH, which needs AWS credentials with cognito-idp:AdminInitiateAuth on this pool; where a
   * second factor is required or turned on, these users still need it. No OAuth flows, no secret. Off by default.
   */
  automationClient?: boolean;
}

export function contentSecurityPolicy(region: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' https://*.execute-api.${region}.amazonaws.com https://*.auth.${region}.amazoncognito.com https://cognito-idp.${region}.amazonaws.com`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    `form-action 'self' https://*.auth.${region}.amazoncognito.com`,
    "object-src 'none'",
  ].join('; ');
}

export class ConsoleStack extends Stack {
  readonly bucket: s3.Bucket;
  readonly distribution: cloudfront.Distribution;
  readonly consoleUrl: string;
  readonly userPoolClient: cognito.UserPoolClient;
  readonly automationClient?: cognito.UserPoolClient;

  constructor(scope: Construct, id: string, props: ConsoleStackProps) {
    super(scope, id, props);
    const name = props.installationName;
    this.bucket = new s3.Bucket(this, 'ConsoleBucket', {
      bucketName: `acp-${name}-console-${Aws.ACCOUNT_ID}-${Aws.REGION}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const headers = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      responseHeadersPolicyName: `acp-${name}-console-security`,
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: contentSecurityPolicy(Aws.REGION), override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
        xssProtection: { protection: true, modeBlock: true, override: true },
      },
    });

    const origin = origins.S3BucketOrigin.withOriginAccessControl(this.bucket);
    const certificate = props.certificateArn ? acm.Certificate.fromCertificateArn(this, 'Certificate', props.certificateArn) : undefined;
    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: `Agent Control Plane console (${name})`,
      defaultRootObject: 'index.html',
      minimumProtocolVersion: certificate ? cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021 : undefined,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      domainNames: props.domainName && certificate ? [props.domainName] : undefined,
      certificate,
      defaultBehavior: {
        origin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: headers,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      },
      additionalBehaviors: {
        '/config.json': {
          origin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          responseHeadersPolicy: headers,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        },
      },
      // SPA routing: unknown paths serve the application shell.
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: '/index.html', ttl: Duration.seconds(0) },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: '/index.html', ttl: Duration.seconds(0) },
      ],
    });
    this.consoleUrl = props.domainName && certificate ? `https://${props.domainName}` : `https://${this.distribution.distributionDomainName}`;

    const sources = existsSync(props.consoleAssetDir)
      ? [s3deploy.Source.asset(props.consoleAssetDir, { exclude: ['config.json'] })]
      : [
          s3deploy.Source.data(
            'index.html',
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Agent Control Plane</title></head><body><main><h1>Agent Control Plane</h1><p>The console bundle was not built before deployment. Run <code>pnpm build</code> and redeploy.</p></main></body></html>',
          ),
        ];
    new s3deploy.BucketDeployment(this, 'ConsoleAssets', {
      destinationBucket: this.bucket,
      sources,
      exclude: ['config.json'],
      prune: true,
      distribution: this.distribution,
      distributionPaths: ['/*'],
    });

    this.userPoolClient = new cognito.UserPoolClient(this, 'ConsoleClient', {
      userPool: props.userPool,
      userPoolClientName: `acp-${name}-console`,
      generateSecret: false,
      authFlows: { userSrp: false, userPassword: false, adminUserPassword: false, custom: false },
      preventUserExistenceErrors: true,
      enableTokenRevocation: true,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.hours(12),
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      oAuth: {
        flows: { authorizationCodeGrant: true, implicitCodeGrant: false, clientCredentials: false },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [`${this.consoleUrl}/`],
        logoutUrls: [`${this.consoleUrl}/`],
      },
    });

    if (props.automationClient) {
      this.automationClient = new cognito.UserPoolClient(this, 'AutomationClient', {
        userPool: props.userPool,
        userPoolClientName: `acp-${name}-automation`,
        generateSecret: false,
        authFlows: { userSrp: false, userPassword: false, adminUserPassword: true, custom: false },
        disableOAuth: true,
        preventUserExistenceErrors: true,
        enableTokenRevocation: true,
        accessTokenValidity: Duration.hours(1),
        idTokenValidity: Duration.hours(1),
        refreshTokenValidity: Duration.hours(1),
      });
      new CfnOutput(this, OUTPUTS.automationClientId, { value: this.automationClient.userPoolClientId, description: 'Cognito app client for scripted test users (ADMIN_USER_PASSWORD_AUTH only)' });
    }

    new CfnOutput(this, OUTPUTS.consoleUrl, { value: `${this.consoleUrl}/` });
    new CfnOutput(this, OUTPUTS.consoleBucket, { value: this.bucket.bucketName });
    new CfnOutput(this, OUTPUTS.distributionId, { value: this.distribution.distributionId });
    new CfnOutput(this, OUTPUTS.distributionDomain, { value: this.distribution.distributionDomainName });
    new CfnOutput(this, OUTPUTS.userPoolClientId, { value: this.userPoolClient.userPoolClientId });
  }
}
