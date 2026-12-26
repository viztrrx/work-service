#!/bin/sh
# Inside the cloud computer, at each start (and after a restore from a save):
# get the newest agent from the site's Worker, then run it.
set -u
mkdir -p /opt/saints

# Claude Code is in the image in parts (see the Dockerfile). Join them, the
# first time only: after that it's on the disk, and in its saves.
join_claude() {
  parts=/opt/saints/claude
  [ -s "$parts/path" ] && [ ! -x /usr/local/bin/claude ] || return 0
  program=$(cat "$parts/path")
  mkdir -p "${program%/*}"
  if cat "$parts"/part.* > "$program.new" && chmod 755 "$program.new"; then
    mv "$program.new" "$program"
  else
    rm -f "$program.new"
    echo "saints-cloud: can't put Claude Code together" >&2
  fi
}
join_claude &

i=1
while [ "$i" -le 6 ]; do
  if curl -fsSL --max-time 30 "${SAINTS_SERVER:?}/term/agent.py" -o /opt/saints/agent.py.new; then
    mv /opt/saints/agent.py.new /opt/saints/agent.py
    break
  fi
  echo "saints-cloud: can't download the agent yet (try $i)" >&2
  sleep "$i"
  i=$((i + 1))
done
if [ ! -s /opt/saints/agent.py ]; then
  echo "saints-cloud: no agent: ${SAINTS_SERVER}/term/agent.py didn't answer" >&2
  exit 1
fi
wait   # for Claude Code
cd /root
exec python3 /opt/saints/agent.py --cloud
