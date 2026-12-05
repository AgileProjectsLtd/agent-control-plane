# SPDX-License-Identifier: Apache-2.0
# Sourced by aws-trial.sh. Makes, calls and removes two throw-away agents so that the connection to AWS agents
# has something real to find and switch:
#   - an Amazon Bedrock agent (Amazon Nova Micro, told to answer "pong"). AWS closed creating these to accounts
#     that were not already using Bedrock Agents (30 July 2026); where AWS refuses, that half is recorded BLOCKED.
#   - an Amazon Bedrock AgentCore runtime that answers "pong" from twenty lines of Python and calls no model.
# The product never calls an agent. This script does, once or twice each, to see whether a request is refused.
# Command shapes are from the AWS documentation as read on 5 December 2026.

SWITCH_OFF_SID="AgentControlPlaneSwitchedOff" # the Sid of the one statement the product adds to a runtime's policy
AGENTS_ENV="$STATE/agents.env"
BA_ID="" BA_ALIAS="" BA_ROLE="" RT_ID="" RT_ARN="" RT_ROLE="" RT_BUCKET=""
[ -f "$AGENTS_ENV" ] && . "$AGENTS_ENV"
BA_NAME="${NAME}-trial-agent"
RT_NAME="$(printf '%s' "$NAME" | tr '-' '_')_trial_runtime"
save_agents() { printf 'BA_ID=%q\nBA_ALIAS=%q\nBA_ROLE=%q\nRT_ID=%q\nRT_ARN=%q\nRT_ROLE=%q\nRT_BUCKET=%q\n' "$BA_ID" "$BA_ALIAS" "$BA_ROLE" "$RT_ID" "$RT_ARN" "$RT_ROLE" "$RT_BUCKET" > "$AGENTS_ENV"; }

test_agents_is_ours() { [ "$1" = "$BA_NAME" ] || [ "$1" = "$RT_NAME" ]; }
field() { printf '%s' "$1" | json "r.$2"; }
wait_for() { # wait_for <wanted> <tries> <command...>: runs the command every 10 s until it prints <wanted>
  local wanted="$1" tries="$2" got=""; shift 2
  while [ "$tries" -gt 0 ]; do got="$("$@" 2>&1)"; [ "$got" = "$wanted" ] && return 0; case "$got" in *FAILED*) break ;; esac; sleep 10; tries=$((tries - 1)); done
  LAST="$got"; return 1
}

# The model for the Bedrock agent: Nova Micro, by its plain name where AWS offers it in the region, else through
# the regional profile. Set TRIAL_MODEL_ID to choose another.
trial_model() {
  if [ -n "${TRIAL_MODEL_ID:-}" ]; then printf '%s' "$TRIAL_MODEL_ID"; return; fi
  case "$REGION" in
    us-east-1 | eu-west-2 | ap-southeast-2) printf 'amazon.nova-micro-v1:0' ;;
    us-*) printf 'us.amazon.nova-micro-v1:0' ;;
    eu-*) printf 'eu.amazon.nova-micro-v1:0' ;;
    *) printf '' ;;
  esac
}

create_bedrock_agent() {
  local model out
  [ -n "$BA_ID" ] && { record agents.make.bedrock-agent PASS "A test Bedrock agent exists" "made earlier"; return; }
  model="$(trial_model)"
  if [ -z "$model" ]; then record agents.make.bedrock-agent SKIP "A test Bedrock agent can be made" "no default model for $REGION: set TRIAL_MODEL_ID to a model or inference profile this region offers"; return; fi
  BA_ROLE="${NAME}-trial-agent-role"
  awsx iam create-role --role-name "$BA_ROLE" --assume-role-policy-document "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"bedrock.amazonaws.com\"},\"Action\":\"sts:AssumeRole\",\"Condition\":{\"StringEquals\":{\"aws:SourceAccount\":\"$ACCOUNT\"}}}]}" > /dev/null 2>&1
  awsx iam put-role-policy --role-name "$BA_ROLE" --policy-name invoke --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["bedrock:InvokeModel","bedrock:InvokeModelWithResponseStream","bedrock:GetInferenceProfile","bedrock:GetFoundationModel"],"Resource":"*"}]}' > /dev/null 2>&1
  save_agents
  sleep 12 # a new role takes a moment to be usable
  out="$(awsx bedrock-agent create-agent --agent-name "$BA_NAME" --foundation-model "$model" \
    --instruction "You are a test agent for a software trial. Whatever you are asked, reply with the single word pong." \
    --agent-resource-role-arn "arn:aws:iam::$ACCOUNT:role/$BA_ROLE" --query agent.agentId --output text 2>&1)"
  if printf '%s' "$out" | grep -q "Maintenance Mode\|AccessDenied"; then
    record agents.make.bedrock-agent BLOCKED "A test Bedrock agent can be made" "AWS refused: this account may not create Bedrock agents (closed to accounts not already using them). $(printf '%s' "$out" | cut -c1-140)"
    return
  fi
  case "$out" in *[!A-Z0-9]* | "") record agents.make.bedrock-agent FAIL "A test Bedrock agent can be made" "$out"; return ;; esac
  BA_ID="$out"; save_agents
  wait_for NOT_PREPARED 12 awsx bedrock-agent get-agent --agent-id "$BA_ID" --query agent.agentStatus --output text
  awsx bedrock-agent prepare-agent --agent-id "$BA_ID" > /dev/null 2>&1
  if ! wait_for PREPARED 30 awsx bedrock-agent get-agent --agent-id "$BA_ID" --query agent.agentStatus --output text; then record agents.make.bedrock-agent FAIL "A test Bedrock agent can be made" "it did not become ready: $LAST"; return; fi
  BA_ALIAS="$(awsx bedrock-agent create-agent-alias --agent-id "$BA_ID" --agent-alias-name live --query agentAlias.agentAliasId --output text 2>&1)"
  save_agents
  if wait_for PREPARED 30 awsx bedrock-agent get-agent-alias --agent-id "$BA_ID" --agent-alias-id "$BA_ALIAS" --query agentAlias.agentAliasStatus --output text; then
    record agents.make.bedrock-agent PASS "A test Bedrock agent can be made" "$BA_NAME, model $model, one alias"
  else
    record agents.make.bedrock-agent FAIL "A test Bedrock agent can be made" "its alias did not become ready: $LAST"
  fi
}

create_runtime() {
  local dir out
  [ -n "$RT_ID" ] && { record agents.make.agentcore-runtime PASS "A test AgentCore runtime exists" "made earlier"; return; }
  if ! command -v python3 > /dev/null 2>&1; then record agents.make.agentcore-runtime SKIP "A test AgentCore runtime can be made" "python3 is needed to package it (AWS CloudShell has it)"; return; fi
  dir="$STATE/runtime"; mkdir -p "$dir"
  cat > "$dir/main.py" <<'PY'
# A stand-in agent for a trial: answers "pong" to anything and calls no model.
import json
from http.server import BaseHTTPRequestHandler, HTTPServer


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._send(200, {"status": "Healthy"}) if self.path == "/ping" else self._send(404, {"error": "not found"})

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self._send(200, {"reply": "pong"}) if self.path == "/invocations" else self._send(404, {"error": "not found"})

    def log_message(self, *args):
        pass


HTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
PY
  python3 - "$dir" <<'PY'
import sys, zipfile
d = sys.argv[1]
with zipfile.ZipFile(d + "/deployment_package.zip", "w", zipfile.ZIP_DEFLATED) as z:
    info = zipfile.ZipInfo("main.py")
    info.external_attr = 0o644 << 16
    z.writestr(info, open(d + "/main.py").read())
PY
  RT_BUCKET="${NAME}-trial-agent-${ACCOUNT}-${REGION}"
  RT_ROLE="${NAME}-trial-runtime-role"
  save_agents
  if [ "$REGION" = "us-east-1" ]; then awsx s3api create-bucket --bucket "$RT_BUCKET" > /dev/null 2>&1; else awsx s3api create-bucket --bucket "$RT_BUCKET" --create-bucket-configuration "LocationConstraint=$REGION" > /dev/null 2>&1; fi
  awsx s3 cp "$dir/deployment_package.zip" "s3://$RT_BUCKET/deployment_package.zip" > /dev/null 2>&1 || { record agents.make.agentcore-runtime FAIL "A test AgentCore runtime can be made" "its code could not be uploaded to s3://$RT_BUCKET"; return; }
  awsx iam create-role --role-name "$RT_ROLE" --assume-role-policy-document "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"AssumeRolePolicy\",\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"bedrock-agentcore.amazonaws.com\"},\"Action\":\"sts:AssumeRole\",\"Condition\":{\"StringEquals\":{\"aws:SourceAccount\":\"$ACCOUNT\"},\"ArnLike\":{\"aws:SourceArn\":\"arn:aws:bedrock-agentcore:$REGION:$ACCOUNT:*\"}}}]}" > /dev/null 2>&1
  awsx iam put-role-policy --role-name "$RT_ROLE" --policy-name runtime --policy-document "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":[\"logs:CreateLogGroup\",\"logs:CreateLogStream\",\"logs:PutLogEvents\",\"logs:DescribeLogStreams\"],\"Resource\":\"arn:aws:logs:$REGION:$ACCOUNT:log-group:/aws/bedrock-agentcore/runtimes/*\"},{\"Effect\":\"Allow\",\"Action\":\"logs:DescribeLogGroups\",\"Resource\":\"arn:aws:logs:$REGION:$ACCOUNT:log-group:*\"},{\"Effect\":\"Allow\",\"Action\":[\"xray:PutTraceSegments\",\"xray:PutTelemetryRecords\",\"xray:GetSamplingRules\",\"xray:GetSamplingTargets\"],\"Resource\":\"*\"},{\"Effect\":\"Allow\",\"Action\":\"cloudwatch:PutMetricData\",\"Resource\":\"*\",\"Condition\":{\"StringEquals\":{\"cloudwatch:namespace\":\"bedrock-agentcore\"}}}]}" > /dev/null 2>&1
  sleep 12
  out="$(awsx bedrock-agentcore-control create-agent-runtime --agent-runtime-name "$RT_NAME" \
    --agent-runtime-artifact "{\"codeConfiguration\":{\"code\":{\"s3\":{\"bucket\":\"$RT_BUCKET\",\"prefix\":\"deployment_package.zip\"}},\"runtime\":\"PYTHON_3_13\",\"entryPoint\":[\"main.py\"]}}" \
    --role-arn "arn:aws:iam::$ACCOUNT:role/$RT_ROLE" --network-configuration networkMode=PUBLIC --protocol-configuration serverProtocol=HTTP --output json 2>&1)"
  RT_ID="$(printf '%s' "$out" | json 'r.agentRuntimeId')"; RT_ARN="$(printf '%s' "$out" | json 'r.agentRuntimeArn')"
  if [ -z "$RT_ID" ]; then record agents.make.agentcore-runtime FAIL "A test AgentCore runtime can be made" "$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-240)"; return; fi
  save_agents
  if wait_for READY 60 awsx bedrock-agentcore-control get-agent-runtime --agent-runtime-id "$RT_ID" --query status --output text; then
    record agents.make.agentcore-runtime PASS "A test AgentCore runtime can be made" "$RT_NAME, Python, no model"
  else
    record agents.make.agentcore-runtime FAIL "A test AgentCore runtime can be made" "it did not become ready: $LAST"
  fi
}

test_agents_create() {
  say "  Making two throw-away agents for the trial (a few minutes)…"
  create_bedrock_agent
  create_runtime
}

# test_agents_invoke <kind> <ref json>: one request. Sets INVOKE to answered or refused, and INVOKE_DETAIL.
test_agents_invoke() {
  local kind="$1" id out
  id="$(field "$2" resourceId)"
  if [ "$kind" = "bedrock-agent" ]; then
    if ! python3 -c 'import boto3' > /dev/null 2>&1; then INVOKE="unknown"; INVOKE_DETAIL="python3 with boto3 is needed to call a Bedrock agent (AWS CloudShell has it)"; return; fi
    out="$(AWS_DEFAULT_REGION="$REGION" AWS_PROFILE="${PROFILE:-${AWS_PROFILE:-}}" python3 - "$id" "$BA_ALIAS" <<'PY' 2>&1
import sys, time, boto3
try:
    r = boto3.client("bedrock-agent-runtime").invoke_agent(agentId=sys.argv[1], agentAliasId=sys.argv[2], sessionId="acp-trial-%d" % time.time(), inputText="ping")
    text = "".join(e["chunk"]["bytes"].decode() for e in r["completion"] if "chunk" in e)
    print("ANSWERED " + text.strip()[:60])
except Exception as e:  # the refusal can arrive when calling or while reading the answer
    code = getattr(e, "response", {}).get("Error", {}).get("Code") or type(e).__name__
    print("ERROR %s: %s" % (code, str(e)[:160]))
PY
)"
  else
    out="$(awsx bedrock-agentcore invoke-agent-runtime --agent-runtime-arn "$(field "$2" arn)" --qualifier DEFAULT \
      --runtime-session-id "acp-trial-session-$(date +%s)-000000000000000000" --content-type application/json \
      --cli-binary-format raw-in-base64-out --payload '{"prompt":"ping"}' "$STATE/runtime-reply.json" 2>&1 > /dev/null && echo "ANSWERED $(cut -c1-60 "$STATE/runtime-reply.json")")"
    case "$out" in ANSWERED*) ;; *) out="ERROR $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-200)" ;; esac
  fi
  case "$out" in ANSWERED*) INVOKE="answered" ;; *) INVOKE="refused" ;; esac
  INVOKE_DETAIL="$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-220)"
}

# test_agents_state_at_aws <kind> <ref json>: asks AWS directly, not through the product. Prints on, off or partly.
test_agents_state_at_aws() {
  local kind="$1" id states total refusing policy
  id="$(field "$2" resourceId)"
  if [ "$kind" = "bedrock-agent" ]; then
    states="$(awsx bedrock-agent list-agent-aliases --agent-id "$id" --query 'agentAliasSummaries[].[agentAliasId,aliasInvocationState]' --output text 2>&1)"
    total="$(printf '%s\n' "$states" | grep -c .)"; refusing="$(printf '%s\n' "$states" | grep -c REJECT_INVOCATIONS)"
    if [ "$refusing" = "0" ]; then echo on; elif [ "$refusing" = "$total" ]; then echo off; else echo "partly ($refusing of $total aliases refuse: $(printf '%s' "$states" | tr '\n\t' ', '))"; fi
  else
    policy="$(awsx bedrock-agentcore-control get-resource-policy --resource-arn "$(field "$2" arn)" --query policy --output text 2>&1)"
    if printf '%s' "$policy" | grep -q "$SWITCH_OFF_SID" && printf '%s' "$policy" | grep -q '"Deny"'; then echo off; else echo on; fi
  fi
}

test_agents_delete() {
  say "  Removing the trial's agents…"
  local left=""
  if [ -n "$BA_ID" ]; then
    [ -n "$BA_ALIAS" ] && awsx bedrock-agent delete-agent-alias --agent-id "$BA_ID" --agent-alias-id "$BA_ALIAS" > /dev/null 2>&1
    awsx bedrock-agent delete-agent --agent-id "$BA_ID" --skip-resource-in-use-check > /dev/null 2>&1 || left="$left Bedrock agent $BA_ID;"
  fi
  if [ -n "$BA_ROLE" ]; then awsx iam delete-role-policy --role-name "$BA_ROLE" --policy-name invoke > /dev/null 2>&1; awsx iam delete-role --role-name "$BA_ROLE" > /dev/null 2>&1; fi
  if [ -n "$RT_ID" ]; then
    awsx bedrock-agentcore-control delete-agent-runtime --agent-runtime-id "$RT_ID" > /dev/null 2>&1 || left="$left AgentCore runtime $RT_ID;"
    local group
    for group in $(awsx logs describe-log-groups --log-group-name-prefix "/aws/bedrock-agentcore/runtimes/$RT_ID" --query 'logGroups[].logGroupName' --output text 2> /dev/null); do awsx logs delete-log-group --log-group-name "$group" > /dev/null 2>&1; done
  fi
  if [ -n "$RT_BUCKET" ]; then awsx s3 rb "s3://$RT_BUCKET" --force > /dev/null 2>&1; awsx s3api head-bucket --bucket "$RT_BUCKET" > /dev/null 2>&1 && left="$left bucket $RT_BUCKET;"; fi
  if [ -n "$RT_ROLE" ]; then awsx iam delete-role-policy --role-name "$RT_ROLE" --policy-name runtime > /dev/null 2>&1; awsx iam delete-role --role-name "$RT_ROLE" > /dev/null 2>&1; fi
  for role in "$BA_ROLE" "$RT_ROLE"; do [ -n "$role" ] && awsx iam get-role --role-name "$role" > /dev/null 2>&1 && left="$left role $role;"; done
  empty agents.cleanup "The trial's own agents, roles and bucket are removed" "$left"
  BA_ID="" BA_ALIAS="" BA_ROLE="" RT_ID="" RT_ARN="" RT_ROLE="" RT_BUCKET=""; save_agents
}
