# The cloud computer: Debian with the usual command-line tools, and the agent,
# which connects out to the site's Worker (it's downloaded from there at each
# start, so it's always the newest; see start.sh).
#
# Keep every step here small: under about 200 MB on disk (60 MB or so as
# uploaded). Cloudflare's registry takes about 0.7 seconds per MB to confirm
# one step's files, and Docker gives up after 30 ("failed commit on ref …
# timeout awaiting response headers"). docker.mjs uploads them in its place
# and waits longer; small steps keep each wait short, and a try that fails
# cheap. That is why this starts from the slim image (node:24-trixie has a step
# of 240 MB), installs in several steps, and cuts Claude Code, one very big
# program, in parts. tests/browser/own-computer.mjs checks the sizes
# (CLOUD_DOCKER).

# Claude Code, from npm; its program in four parts (start.sh joins them).
FROM node:24-trixie-slim AS claude
RUN npm install -g @anthropic-ai/claude-code && claude --version \
 && program=$(readlink -f /usr/local/bin/claude) && mkdir /parts \
 && printf '%s' "$program" > /parts/path \
 && split -n 4 -d -a 1 "$program" /parts/part. \
 && find /usr/local/lib/node_modules/@anthropic-ai -samefile "$program" -delete

# Debian 13 with Node.js 24, npm and Yarn.
FROM node:24-trixie-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl wget git gnupg openssh-client rsync locales \
 && sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && locale-gen \
 && rm -rf /var/lib/apt/lists/*
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bash-completion tmux nano less htop tree jq ripgrep fd-find \
      zip unzip bzip2 xz-utils file sqlite3 patch \
      dnsutils iputils-ping netcat-openbsd procps sudo \
 && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
 && rm -rf /var/lib/apt/lists/*
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-pip python3-venv pipx vim gh \
 && rm -rf /var/lib/apt/lists/*
# Compilers, in three steps, and the libraries programs are most often built with.
RUN apt-get update && apt-get install -y --no-install-recommends cpp binutils make \
 && rm -rf /var/lib/apt/lists/*
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev \
 && rm -rf /var/lib/apt/lists/*
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      g++ pkg-config autoconf automake libtool \
      libssl-dev libffi-dev zlib1g-dev libbz2-dev liblzma-dev \
      libreadline-dev libsqlite3-dev \
 && rm -rf /var/lib/apt/lists/*

# pnpm from npm; uv for Python projects.
RUN npm install -g pnpm && npm cache clean --force
RUN PIPX_HOME=/opt/pipx PIPX_BIN_DIR=/usr/local/bin pipx install uv \
 && rm -rf /root/.cache

COPY --from=claude /usr/local/lib/node_modules/@anthropic-ai /usr/local/lib/node_modules/@anthropic-ai
COPY --from=claude /parts/path /parts/part.0 /opt/saints/claude/
COPY --from=claude /parts/part.1 /opt/saints/claude/
COPY --from=claude /parts/part.2 /opt/saints/claude/
COPY --from=claude /parts/part.3 /opt/saints/claude/
RUN program=$(cat /opt/saints/claude/path) && ln -s "..${program#/usr/local}" /usr/local/bin/claude

# (A login shell sets PATH again from /etc/profile: ~/.local/bin, where pipx
# and pip --user put programs, is added there.)
# The prompt says "cloud" (the container's own name is a random one).
RUN echo 'case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH="$HOME/.local/bin:$PATH" ;; esac' > /etc/profile.d/local-bin.sh \
 && printf '%s\n' "PS1='\\[\\e[1;32m\\]\\u@cloud\\[\\e[0m\\]:\\[\\e[1;34m\\]\\w\\[\\e[0m\\]\\\$ '" >> /root/.bashrc
ENV LANG=en_US.UTF-8 \
    SHELL=/bin/bash \
    PIP_BREAK_SYSTEM_PACKAGES=1 \
    PATH=/root/.local/bin:$PATH

COPY start.sh /opt/saints/start.sh
RUN chmod +x /opt/saints/start.sh
WORKDIR /root
CMD ["/opt/saints/start.sh"]
