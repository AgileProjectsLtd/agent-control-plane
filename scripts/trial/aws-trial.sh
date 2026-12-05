#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Tries Agent Control Plane for real, in an AWS account you choose, and writes down what happened.
#
# It installs the product under a name of its own, checks what was created, walks you through the parts only a
# person can check (the emails, signing in, inviting someone), tries the connection to AWS agents, upgrades,
# uninstalls, installs again, then erases everything and looks for anything left behind.
#
#   scripts/trial/aws-trial.sh all --admin-email you@your-organisation.example [--second-email colleague@...]
#                                  [--name acptrial] [--region <region>] [--profile <name>]
#   scripts/trial/aws-trial.sh <step>        one step: preflight plan install checks people agents usage upgrade
#                                            uninstall reinstall erase leftovers report
#   scripts/trial/aws-trial.sh status        what has been recorded so far
#
# It creates real AWS resources, which AWS bills to the account (a few cents for a short trial), and removes them
# again in the "erase" step. It never touches anything that does not carry the trial's name. Results go to
# .acp/trial/report.md, with the account number and email addresses left out. See docs/operations.md.
set -uo pipefail
cd "$(dirname "$0")/../.."

STATE=".acp/trial"
mkdir -p "$STATE"
RESULTS="$STATE/results.tsv"
CONFIG="$STATE/config"
touch "$RESULTS"

# ---------------- options ----------------
STEP="${1:-help}"
[ $# -gt 0 ] && shift
NAME="" REGION="" PROFILE="" ADMIN="" SECOND="" ACCOUNT="" ASSUME_YES=""
[ -f "$CONFIG" ] && . "$CONFIG"
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="$2"; shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    --profile) PROFILE="$2"; shift 2 ;;
    --admin-email) ADMIN="$2"; shift 2 ;;
    --second-email) SECOND="$2"; shift 2 ;;
    --yes) ASSUME_YES=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done
NAME="${NAME:-acptrial}"
REGION="${REGION:-${AWS_REGION:-${AWS_DEFAULT_REGION:-}}}"
save_config() { printf 'NAME=%q\nREGION=%q\nPROFILE=%q\nADMIN=%q\nSECOND=%q\nACCOUNT=%q\n' "$NAME" "$REGION" "$PROFILE" "$ADMIN" "$SECOND" "$ACCOUNT" > "$CONFIG"; }
save_config

say() { printf '%s\n' "$*"; }
head1() { printf '\n== %s ==\n' "$*"; }
die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

awsx() { if [ -n "$PROFILE" ]; then aws --region "$REGION" --profile "$PROFILE" "$@"; else aws --region "$REGION" "$@"; fi; }
# The product's own commands, with the trial's name, region and sign-in.
acp() {
  local command="$1"; shift
  if [ -n "$PROFILE" ]; then ./install.sh "$command" --name "$NAME" --region "$REGION" --profile "$PROFILE" "$@"; else ./install.sh "$command" --name "$NAME" --region "$REGION" "$@"; fi
}

# record <id> <PASS|FAIL|SKIP|BLOCKED> <what was checked> [detail]: one line per check; a later run replaces it.
record() {
  local id="$1" result="$2" what="$3" detail="${4:-}"
  detail="$(printf '%s' "$detail" | tr '\t\n' '  ' | cut -c1-300)"
  grep -v "^${id}	" "$RESULTS" > "$RESULTS.tmp" 2>/dev/null || true
  printf '%s\t%s\t%s\t%s\t%s\n' "$id" "$result" "$what" "$detail" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$RESULTS.tmp"
  mv "$RESULTS.tmp" "$RESULTS"
  printf '  [%s] %s%s\n' "$result" "$what" "${detail:+ — $detail}"
}
# expect <id> <what> <wanted> <got>
expect() { if [ "$3" = "$4" ]; then record "$1" PASS "$2" "$4"; else record "$1" FAIL "$2" "wanted \"$3\", got \"$4\""; fi; }
# empty <id> <what> <found>: PASS when nothing was found.
empty() { local found; found="$(printf '%s' "$3" | tr -s '[:space:]' ' ' | sed 's/^ //; s/ $//')"; if [ -z "$found" ] || [ "$found" = "None" ]; then record "$1" PASS "$2" "none"; else record "$1" FAIL "$2" "found: $found"; fi; }
# ask <id> <question>: a person answers y, n or s (skip).
ask() {
  local id="$1" question="$2" answer note=""
  if [ -n "$ASSUME_YES" ]; then record "$id" SKIP "$question" "not asked (--yes)"; return; fi
  printf '\n%s\n  y = yes, n = no, s = skip: ' "$question"
  read -r answer
  case "$answer" in
    y | Y | yes) record "$id" PASS "$question" "confirmed by a person" ;;
    n | N | no) printf '  What happened instead? '; read -r note; record "$id" FAIL "$question" "$note" ;;
    *) record "$id" SKIP "$question" "skipped" ;;
  esac
}
pause() { [ -n "$ASSUME_YES" ] && return; printf '\n%s\nPress Enter when done. ' "$*"; read -r _; }
timed() { local start end; start="$(date +%s)"; "$@"; local code=$?; end="$(date +%s)"; ELAPSED=$((end - start)); return $code; }
minutes() { printf '%d min %02d s' $(($1 / 60)) $(($1 % 60)); }

stack_status() { awsx cloudformation describe-stacks --stack-name "$1" --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo "ABSENT"; }
# A stack output, looked for in the installation's three stacks.
output() {
  local key="$1" kind value
  for kind in foundation console application; do
    value="$(awsx cloudformation describe-stacks --stack-name "$NAME-$kind" --query "Stacks[0].Outputs[?OutputKey=='$key'].OutputValue | [0]" --output text 2>/dev/null)"
    if [ -n "$value" ] && [ "$value" != "None" ]; then printf '%s' "$value"; return 0; fi
  done
  return 1
}
need_settings() {
  [ -n "$REGION" ] || die "give --region <region> (or set AWS_REGION)"
  command -v aws > /dev/null 2>&1 || die "the AWS CLI is needed (https://docs.aws.amazon.com/cli/)"
}

# ---------------- steps ----------------

step_preflight() {
  head1 "Before starting"
  need_settings
  [ -n "$ADMIN" ] || die "give --admin-email <address>: an address whose mailbox you can read"
  local arn node_ok toolkit existing
  arn="$(awsx sts get-caller-identity --query Arn --output text 2>&1)" || die "not signed in to AWS: $arn"
  ACCOUNT="$(awsx sts get-caller-identity --query Account --output text)"
  save_config
  case "$arn" in *:root) record pre.identity FAIL "Signed in as something other than the root user" "root user"; die "use an administrator sign-in, not the account's root user" ;; esac
  record pre.identity PASS "Signed in as something other than the root user" "${arn##*:}"
  node_ok="$(node -e 'const [a,b]=process.versions.node.split(".").map(Number);console.log(a>22||(a===22&&b>=13)?"yes":"no")' 2>/dev/null || echo "missing")"
  expect pre.node "Node.js 22.13 or newer is here" "yes" "$node_ok"
  record pre.where PASS "Where it is being tried" "$( [ -n "${AWS_EXECUTION_ENV:-}" ] && echo "AWS CloudShell" || uname -s ), region $REGION, AWS CLI $(aws --version 2>&1 | cut -d' ' -f1)"
  toolkit="$(stack_status CDKToolkit)"
  record pre.bootstrap PASS "Whether the account was already prepared for the AWS CDK" "$( [ "$toolkit" = "ABSENT" ] && echo "no: the installer's own preparation step will be tried" || echo "yes ($toolkit): the preparation step will not be tried" )"
  existing="$(stack_status "$NAME-foundation")"
  if [ "$existing" != "ABSENT" ] && ! grep -q '^install.run	' "$RESULTS"; then
    die "an installation called \"$NAME\" already exists here and this trial did not make it. Choose another --name."
  fi
  say "  Trial name \"$NAME\" in region $REGION, account ending ${ACCOUNT#????????}. First administrator: $ADMIN."
}

step_plan() {
  head1 "The plan, changing nothing (--dry-run)"
  say "  The first run fetches the project's dependencies, which takes a few minutes and prints nothing here."
  acp install --admin-email "$ADMIN" --dry-run > "$STATE/plan.log" 2>&1
  local code=$?
  expect plan.exit "install --dry-run finishes without an error" "0" "$code"
  grep -q "nothing was changed" "$STATE/plan.log" && record plan.says PASS "It says nothing was changed" || record plan.says FAIL "It says nothing was changed" "see $STATE/plan.log"
  expect plan.nothing "It created nothing" "ABSENT" "$(stack_status "$NAME-foundation")"
  if [ "$code" != "0" ]; then
    say "  The last lines of $STATE/plan.log:"
    tail -n 12 "$STATE/plan.log" | sed 's/^/    /'
    return 1
  fi
}

step_install() {
  head1 "Install (allow half an hour)"
  local start code
  start="$(date +%s)"
  acp install --admin-email "$ADMIN" --yes --bootstrap 2>&1 | tee "$STATE/install.log"
  code="${PIPESTATUS[0]}"
  ELAPSED=$(($(date +%s) - start))
  if [ "$code" = "0" ]; then record install.run PASS "The installer finishes without an error" "$(minutes "$ELAPSED"), dependencies and build included"; else record install.run FAIL "The installer finishes without an error" "exit $code; see $STATE/install.log"; fi
  grep -q "temporary password" "$STATE/install.log" && record install.admin PASS "It says the first administrator was emailed a temporary password" || record install.admin FAIL "It says the first administrator was emailed a temporary password" "not in the output"
  grep -q "^Console: https://" "$STATE/install.log" && record install.address PASS "It prints the console address" || record install.address FAIL "It prints the console address" "not in the output"
}

step_checks() {
  head1 "What was created"
  local kind status url api pool client code i
  for kind in foundation console application; do
    status="$(stack_status "$NAME-$kind")"
    case "$status" in CREATE_COMPLETE | UPDATE_COMPLETE) record "check.stack.$kind" PASS "Stack $NAME-$kind is complete" "$status" ;; *) record "check.stack.$kind" FAIL "Stack $NAME-$kind is complete" "$status" ;; esac
  done
  acp status > "$STATE/status.log" 2>&1
  expect check.status "The status command works" "0" "$?"

  url="$(output ConsoleUrl)"; api="$(output ApiUrl)"; pool="$(output UserPoolId)"; client="$(output UserPoolClientId)"
  code="000"
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$url" || true)"
    [ "$code" = "200" ] && break
    sleep 30
  done
  expect check.console "The console address serves the sign-in page" "200" "$code"
  expect check.api-closed "The API refuses a request with no sign-in" "401" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "${api%/}/api/v1/me" || true)"

  expect check.invite-only "The sign-in service only takes accounts an administrator made" "True" "$(awsx cognito-idp describe-user-pool --user-pool-id "$pool" --query 'UserPool.AdminCreateUserConfig.AllowAdminCreateUserOnly' --output text 2>&1)"
  # A stranger tries to register. This must be refused.
  local stranger="trial-stranger-$$@example.com" signup
  signup="$(awsx cognito-idp sign-up --client-id "$client" --username "$stranger" --password "Trial-Stranger-$$-Aa1" 2>&1)"
  if printf '%s' "$signup" | grep -q "NotAuthorizedException" && ! printf '%s' "$signup" | grep -q "SECRET_HASH"; then
    record check.no-signup PASS "A stranger cannot register themselves" "refused by the sign-in service"
  else
    record check.no-signup FAIL "A stranger cannot register themselves" "$signup"
    awsx cognito-idp admin-delete-user --user-pool-id "$pool" --username "$stranger" > /dev/null 2>&1 || true
  fi
  expect check.admin-account "The first administrator has an account waiting for its first sign-in" "FORCE_CHANGE_PASSWORD" "$(awsx cognito-idp list-users --user-pool-id "$pool" --filter "email = \"$ADMIN\"" --query 'Users[0].UserStatus' --output text 2>&1)"

  local table bucket
  for table in registry config ledger audit; do
    expect "check.recovery.$table" "Table acp-$NAME-$table can be restored to a point in time" "ENABLED" "$(awsx dynamodb describe-continuous-backups --table-name "acp-$NAME-$table" --query 'ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus' --output text 2>&1)"
  done
  bucket="$(output ConfigBucketName)"
  expect check.versions "The documents bucket keeps every version" "Enabled" "$(awsx s3api get-bucket-versioning --bucket "$bucket" --query Status --output text 2>&1)"
  expect check.private "The documents bucket blocks all public access" "True True True True" "$(awsx s3api get-public-access-block --bucket "$bucket" --query 'PublicAccessBlockConfiguration.[BlockPublicAcls,IgnorePublicAcls,BlockPublicPolicy,RestrictPublicBuckets]' --output text 2>&1 | tr '\t' ' ')"

  # No function may run an AI tool, call a model, or change who can do what.
  local fn role allowed
  for fn in api ops housekeeping agents agent-sync; do
    role="$(awsx lambda get-function-configuration --function-name "acp-$NAME-$fn" --query Role --output text 2>/dev/null)"
    if [ -z "$role" ] || [ "$role" = "None" ]; then record "check.function.$fn" FAIL "Function acp-$NAME-$fn exists" "not found"; continue; fi
    record "check.function.$fn" PASS "Function acp-$NAME-$fn exists"
    allowed="$(awsx iam simulate-principal-policy --policy-source-arn "$role" --action-names \
      bedrock:InvokeModel bedrock:InvokeModelWithResponseStream bedrock:InvokeAgent bedrock:CreateAgent bedrock:DeleteAgent \
      bedrock-agentcore:InvokeAgentRuntime bedrock-agentcore:CreateAgentRuntime bedrock-agentcore:DeleteAgentRuntime \
      iam:CreateUser iam:CreateAccessKey iam:PutRolePolicy iam:AttachRolePolicy iam:CreateRole iam:PassRole \
      --query "EvaluationResults[?EvalDecision=='allowed'].EvalActionName" --output text 2>&1)"
    empty "check.cannot.$fn" "acp-$NAME-$fn cannot run an agent, call a model, make or delete an agent, or change IAM" "$allowed"
  done

  # The two once-a-day jobs, run once now.
  local job
  for job in housekeeping agent-sync; do
    awsx lambda invoke --function-name "acp-$NAME-$job" --cli-binary-format raw-in-base64-out --payload '{}' "$STATE/$job.json" > "$STATE/$job.meta" 2>&1
    if grep -q "FunctionError" "$STATE/$job.meta"; then record "check.job.$job" FAIL "The daily $job job runs" "$(cut -c1-200 "$STATE/$job.json" 2>/dev/null)"; else record "check.job.$job" PASS "The daily $job job runs" "$(cut -c1-160 "$STATE/$job.json" 2>/dev/null)"; fi
  done
  expect check.alarms "Three error alarms exist" "3" "$(awsx cloudwatch describe-alarms --alarm-name-prefix "acp-$NAME-" --query 'length(MetricAlarms)' --output text 2>&1)"
}

step_people() {
  head1 "The parts only a person can check"
  local url; url="$(output ConsoleUrl)"
  say "Console address: $url"
  ask people.admin-email "Did $ADMIN receive an email with a temporary password? (Look in junk mail too.)"
  ask people.first-sign-in "At the console address: sign in with the temporary password, choose your own password, then name the organisation and its currency. Did that all work?"
  acp status > "$STATE/status-after-setup.log" 2>&1
  grep -q "Organisation: .*active" "$STATE/status-after-setup.log" && record people.status PASS "The status command now shows the organisation" || record people.status FAIL "The status command now shows the organisation" "$(grep 'Organisation' "$STATE/status-after-setup.log" | cut -c1-120)"
  ask people.entry "Add one use case by hand (any made-up entry) and open it. Did it save and show its card?"
  if [ -n "$SECOND" ]; then
    ask people.invite "On People, invite $SECOND with any role. Did they receive the invitation email with a temporary password?"
    ask people.accept "As $SECOND (a private browser window): sign in, choose a password, accept the invitation. Do they see the register with that role?"
  else
    record people.invite SKIP "Invite a colleague and have them accept" "no --second-email given"
  fi
  ask people.reset "Sign out. On the sign-in page choose \"Forgot your password?\". Did the code arrive by email and the new password work?"
  ask people.export "As the administrator: Settings, Export everything. Did a file download and does it hold the entry you made?"

  head1 "An administrator account from the AWS account"
  local target="${SECOND:-$ADMIN}"
  acp admin --email "$target" > "$STATE/admin.log" 2>&1
  expect people.admin-command "The admin command works (for $target)" "0" "$?"
  say "$(sed 's/^/  /' "$STATE/admin.log")"
}

# Asks the installation's own agents function, as the product does. Prints the reply.
agents_ask() { awsx lambda invoke --function-name "acp-$NAME-agents" --cli-binary-format raw-in-base64-out --payload "$1" "$STATE/agents-reply.json" > /dev/null 2>&1 && cat "$STATE/agents-reply.json"; }
json() { node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{try{const v=new Function("r","return "+process.argv[1])(JSON.parse(s));console.log(v===undefined?"":typeof v==="string"?v:JSON.stringify(v))}catch(e){console.log("")}})' "$1"; }

step_agents() {
  head1 "The connection to AWS agents"
  . scripts/trial/test-agents.sh
  local listing count
  test_agents_create
  listing="$(agents_ask '{"op":"list"}')"
  expect agents.list "The installation can list the agents in the account" "true" "$(printf '%s' "$listing" | json 'r.ok')"
  count="$(printf '%s' "$listing" | json 'r.result.agents.length')"
  record agents.found "$( [ "${count:-0}" -gt 0 ] 2>/dev/null && echo PASS || echo BLOCKED )" "It finds at least one agent" "${count:-0} found; problems reported: $(printf '%s' "$listing" | json 'r.result.errors.map(e=>e.kind+": "+e.message).join("; ")' | cut -c1-200)"
  if [ "${count:-0}" -gt 0 ] 2>/dev/null; then
    local n=0 ref kind label
    while [ "$n" -lt "$count" ]; do
      ref="$(printf '%s' "$listing" | json "(({kind,region,resourceId,arn})=>({kind,region,resourceId,arn}))(r.result.agents[$n])")"
      kind="$(printf '%s' "$listing" | json "r.result.agents[$n].kind")"
      label="$(printf '%s' "$listing" | json "r.result.agents[$n].name")"
      # Only agents this trial made are switched; anything else in the account is listed and left alone.
      if test_agents_is_ours "$label"; then switch_one "$kind" "$ref" "$label"; else say "  (left alone: $label, $kind)"; fi
      n=$((n + 1))
    done
  fi
  ask agents.page "In the console as the administrator: open \"AWS agents\" and choose Refresh now. Does it list the trial's agents, flagged as not in the register?"
  ask agents.link "Choose \"Add to the register\" for one, fill the card in, and mark it as in use. Does the entry show \"At AWS\" with its state?"
  ask agents.pause "Pause that entry. Does it say the agent was switched off at AWS, and does the AWS console agree?"
  ask agents.resume "Resume it. Does it say the agent is switched back on?"
  pause "The trial's agents are about to be deleted. If you want to look at anything first, do it now."
  test_agents_delete
}

# switch_one <kind> <ref json> <name>: state, off, check at AWS, on, check at AWS, usage.
switch_one() {
  local kind="$1" ref="$2" label="$3" id="agents.$1" reply state restore="{}"
  reply="$(agents_ask "{\"op\":\"state\",\"agent\":$ref}")"
  expect "$id.state" "$label: its state can be read" "on" "$(printf '%s' "$reply" | json 'r.ok?r.result.state:r.error.message')"
  local can_call=""
  test_agents_invoke "$kind" "$ref"
  if [ "$INVOKE" = "answered" ]; then can_call=1; record "$id.before" PASS "$label: it answers a request before being switched off" "$INVOKE_DETAIL"; else record "$id.before" BLOCKED "$label: it answers a request before being switched off" "$INVOKE_DETAIL"; fi

  reply="$(agents_ask "{\"op\":\"switch-off\",\"agent\":$ref}")"
  state="$(printf '%s' "$reply" | json 'r.ok?r.result.state:r.error.code+": "+r.error.message')"
  restore="$(printf '%s' "$reply" | json 'r.ok?(r.result.restore||{}):{}')"
  expect "$id.off" "$label: switching off is reported as off, read back from AWS" "off" "$state"
  empty "$id.off-failures" "$label: no part of the switch-off failed" "$(printf '%s' "$reply" | json '(r.result&&r.result.failures||[]).join("; ")')"
  expect "$id.off-at-aws" "$label: AWS itself shows it refusing requests" "off" "$(test_agents_state_at_aws "$kind" "$ref")"
  if [ -n "$can_call" ]; then
    sleep "${TRIAL_SETTLE_SECONDS:-20}"
    test_agents_invoke "$kind" "$ref"; expect "$id.refused" "$label: a request is refused while it is off ($INVOKE_DETAIL)" "refused" "$INVOKE"
  else
    record "$id.refused" BLOCKED "$label: a request is refused while it is off" "it could not be called even before it was switched off"
  fi

  reply="$(agents_ask "{\"op\":\"switch-on\",\"agent\":$ref,\"restore\":$restore}")"
  expect "$id.on" "$label: switching back on is reported as on" "on" "$(printf '%s' "$reply" | json 'r.ok?r.result.state:r.error.code+": "+r.error.message')"
  expect "$id.on-at-aws" "$label: AWS itself shows it taking requests again" "on" "$(test_agents_state_at_aws "$kind" "$ref")"
  if [ -n "$can_call" ]; then
    sleep "${TRIAL_SETTLE_SECONDS:-20}"
    test_agents_invoke "$kind" "$ref"; expect "$id.after" "$label: it answers a request again ($INVOKE_DETAIL)" "answered" "$INVOKE"
  else
    record "$id.after" BLOCKED "$label: it answers a request again" "it could not be called even before it was switched off"
  fi

  # Usage is read from CloudWatch, which runs some minutes behind: a count that is not there yet is not a failure.
  reply="$(agents_ask "{\"op\":\"usage\",\"month\":\"$(date -u +%Y-%m)\",\"agents\":[$ref]}")"
  local uses; uses="$(printf '%s' "$reply" | json 'r.ok?String(r.result[0].uses):"error: "+r.error.message')"
  case "$uses" in error*) record "$id.usage" FAIL "$label: its request count can be read" "$uses" ;; null) record "$id.usage" SKIP "$label: its request count can be read" "CloudWatch has no figure yet; run \"aws-trial.sh usage\" again in 15 minutes" ;; *) record "$id.usage" PASS "$label: its request count can be read" "$uses this month" ;; esac
}

step_upgrade() {
  head1 "Upgrade (the same version onto itself: the path is what is tried)"
  timed acp upgrade --yes > "$STATE/upgrade.log" 2>&1
  local code=$?
  if [ "$code" = "0" ]; then record upgrade.run PASS "The upgrade command finishes without an error" "$(minutes "$ELAPSED")"; else record upgrade.run FAIL "The upgrade command finishes without an error" "exit $code; see $STATE/upgrade.log"; fi
  acp status > "$STATE/status-after-upgrade.log" 2>&1
  grep -q "Organisation: .*active" "$STATE/status-after-upgrade.log" && record upgrade.data PASS "The organisation is still there afterwards" || record upgrade.data FAIL "The organisation is still there afterwards" "$(grep 'Organisation' "$STATE/status-after-upgrade.log" | cut -c1-120)"
  ask upgrade.sign-in "Reload the console. Are you still able to sign in, and is your entry still there?"
}

step_uninstall() {
  head1 "Uninstall, keeping the data"
  timed acp uninstall --yes --confirm-name "$NAME" > "$STATE/uninstall.log" 2>&1
  local code=$?
  if [ "$code" = "0" ]; then record uninstall.run PASS "The uninstall command finishes without an error" "$(minutes "$ELAPSED")"; else record uninstall.run FAIL "The uninstall command finishes without an error" "exit $code; see $STATE/uninstall.log"; fi
  expect uninstall.application "The application stack is gone" "ABSENT" "$(stack_status "$NAME-application")"
  expect uninstall.console "The console stack is gone" "ABSENT" "$(stack_status "$NAME-console")"
  case "$(stack_status "$NAME-foundation")" in CREATE_COMPLETE | UPDATE_COMPLETE) record uninstall.kept PASS "The data stack is kept" ;; *) record uninstall.kept FAIL "The data stack is kept" "$(stack_status "$NAME-foundation")" ;; esac
  empty uninstall.functions "No function is left" "$(awsx lambda list-functions --query "Functions[?starts_with(FunctionName, 'acp-$NAME-')].FunctionName" --output text 2>&1)"
  empty uninstall.logs "The functions' logs went with them" "$(awsx logs describe-log-groups --log-group-name-prefix "/aws/lambda/acp-$NAME-" --query 'logGroups[].logGroupName' --output text 2>&1)"
  expect uninstall.table "The register's table is still there" "ACTIVE" "$(awsx dynamodb describe-table --table-name "acp-$NAME-registry" --query 'Table.TableStatus' --output text 2>&1)"
}

step_reinstall() {
  head1 "Install again under the same name: the data should come back"
  timed acp install --admin-email "$ADMIN" --yes > "$STATE/reinstall.log" 2>&1
  local code=$?
  if [ "$code" = "0" ]; then record reinstall.run PASS "Installing again finishes without an error" "$(minutes "$ELAPSED")"; else record reinstall.run FAIL "Installing again finishes without an error" "exit $code; see $STATE/reinstall.log"; fi
  acp status > "$STATE/status-after-reinstall.log" 2>&1
  grep -q "Organisation: .*active" "$STATE/status-after-reinstall.log" && record reinstall.data PASS "The organisation is there again" || record reinstall.data FAIL "The organisation is there again" "$(grep 'Organisation' "$STATE/status-after-reinstall.log" | cut -c1-120)"
  say "New console address: $(output ConsoleUrl)"
  ask reinstall.sign-in "At the new console address: can you sign in with the password you chose before, and is your entry there?"
}

step_erase() {
  head1 "Uninstall and erase the data"
  timed acp uninstall --delete-data --yes --confirm-name "$NAME" > "$STATE/erase.log" 2>&1
  local code=$?
  if [ "$code" = "0" ]; then record erase.run PASS "uninstall --delete-data finishes without an error" "$(minutes "$ELAPSED")"; else record erase.run FAIL "uninstall --delete-data finishes without an error" "exit $code; see $STATE/erase.log"; fi
  step_leftovers
}

step_leftovers() {
  head1 "Anything left behind"
  local kind
  for kind in foundation console application; do expect "left.stack.$kind" "Stack $NAME-$kind is gone" "ABSENT" "$(stack_status "$NAME-$kind")"; done
  empty left.tables "No table is left" "$(awsx dynamodb list-tables --query "TableNames[?starts_with(@, 'acp-$NAME-')]" --output text 2>&1)"
  empty left.buckets "No bucket is left" "$(awsx s3api list-buckets --query "Buckets[?starts_with(Name, 'acp-$NAME-')].Name" --output text 2>&1)"
  empty left.sign-in "No sign-in pool is left" "$(awsx cognito-idp list-user-pools --max-results 60 --query "UserPools[?Name=='acp-$NAME'].Id" --output text 2>&1)"
  empty left.functions "No function is left" "$(awsx lambda list-functions --query "Functions[?starts_with(FunctionName, 'acp-$NAME-')].FunctionName" --output text 2>&1)"
  empty left.logs "No log group is left" "$(awsx logs describe-log-groups --log-group-name-prefix "/aws/lambda/acp-$NAME-" --query 'logGroups[].logGroupName' --output text 2>&1)"
  empty left.schedules "No schedule is left" "$(awsx events list-rules --name-prefix "acp-$NAME-" --query 'Rules[].Name' --output text 2>&1)"
  empty left.alarms "No alarm is left" "$(awsx cloudwatch describe-alarms --alarm-name-prefix "acp-$NAME-" --query 'MetricAlarms[].AlarmName' --output text 2>&1)"
  empty left.roles "No role is left" "$(awsx iam list-roles --query "Roles[?starts_with(RoleName, '$NAME-') || starts_with(RoleName, 'acp-$NAME-')].RoleName" --output text 2>&1)"
  say "  The CDKToolkit stack is left on purpose: other projects in the account may use it."
}

step_usage() {
  head1 "Request counts, read again"
  say "Run this while the installation and the trial's agents still exist (before \"erase\")."
  . scripts/trial/test-agents.sh
  local listing count n=0 ref kind label reply uses
  listing="$(agents_ask '{"op":"list"}')"; count="$(printf '%s' "$listing" | json 'r.result.agents.length')"
  while [ "$n" -lt "${count:-0}" ] 2>/dev/null; do
    ref="$(printf '%s' "$listing" | json "(({kind,region,resourceId,arn})=>({kind,region,resourceId,arn}))(r.result.agents[$n])")"
    kind="$(printf '%s' "$listing" | json "r.result.agents[$n].kind")"; label="$(printf '%s' "$listing" | json "r.result.agents[$n].name")"
    reply="$(agents_ask "{\"op\":\"usage\",\"month\":\"$(date -u +%Y-%m)\",\"agents\":[$ref]}")"
    uses="$(printf '%s' "$reply" | json 'r.ok?String(r.result[0].uses):"error: "+r.error.message')"
    case "$uses" in error*) record "agents.$kind.usage" FAIL "$label: its request count can be read" "$uses" ;; null) record "agents.$kind.usage" SKIP "$label: its request count can be read" "CloudWatch has no figure yet" ;; *) record "agents.$kind.usage" PASS "$label: its request count can be read" "$uses this month" ;; esac
    n=$((n + 1))
  done
}

step_report() {
  local out="$STATE/report.md" account="${ACCOUNT:-}" pass fail other
  pass="$(grep -c '	PASS	' "$RESULTS" || true)"; fail="$(grep -c '	FAIL	' "$RESULTS" || true)"; other="$(grep -c -E '	(SKIP|BLOCKED)	' "$RESULTS" || true)"
  {
    printf '# Trial on AWS\n\n'
    printf 'Commit `%s`, version %s. %s passed, %s failed, %s skipped or blocked.\n\n' "$(git rev-parse --short=12 HEAD 2>/dev/null || echo unknown)" "$(node -p 'require("./package.json").version')" "$pass" "$fail" "$other"
    printf '| Check | Result | Detail | When (UTC) |\n|---|---|---|---|\n'
    awk -F '\t' '{ gsub(/\|/, "/", $3); gsub(/\|/, "/", $4); printf "| %s | %s | %s | %s |\n", $3, $2, $4, $5 }' "$RESULTS"
  } > "$out.raw"
  # Leave out what identifies the account or a person.
  sed -E -e "s/${account:-000000000000}/<ACCOUNT_ID>/g" -e 's/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/<email>/g' -e 's/[a-z0-9]{13,14}\.cloudfront\.net/<console>.cloudfront.net/g' -e 's/[0-9]{12}/<ACCOUNT_ID>/g' "$out.raw" > "$out"
  rm -f "$out.raw"
  head1 "Report"
  say "$pass passed, $fail failed, $other skipped or blocked. Written to $out"
  [ "$fail" = "0" ] || grep '	FAIL	' "$RESULTS" | awk -F '\t' '{ printf "  FAILED: %s — %s\n", $3, $4 }'
}

case "$STEP" in
  all)
    step_preflight
    step_plan || { step_report; die "the installer could not even show its plan, so nothing was installed. Fix what it reported above and run \"$0 all\" again."; }
    step_install
    grep -q '^install.run	PASS' "$RESULTS" || { step_report; die "the install did not finish; nothing further was tried. Fix what it reported, then run \"$0 install\" and the later steps one at a time, or \"$0 erase\" to clear up."; }
    step_checks; step_people; step_agents; step_upgrade; step_uninstall; step_reinstall
    pause "Everything is about to be ERASED from the account: the trial's tables, documents and sign-in accounts."
    step_erase; step_report ;;
  preflight | plan | install | checks | people | agents | usage | upgrade | uninstall | reinstall | erase | leftovers | report)
    need_settings; "step_$STEP"; [ "$STEP" = "report" ] || step_report ;;
  status) column -t -s '	' "$RESULTS" 2>/dev/null || cat "$RESULTS" ;;
  *) sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
