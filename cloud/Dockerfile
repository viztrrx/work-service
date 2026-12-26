# The cloud computer: Debian with the usual command-line tools, and the agent,
# which connects out to the site's Worker (it's downloaded from there at each
# start, so it's always the newest; see start.sh).
#
# node:24-trixie is Debian 13 with Node.js 24, npm, git, curl, wget, gcc, make.
FROM node:24-trixie

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-pip python3-venv pipx \
      bash-completion tmux vim nano less htop tree jq ripgrep fd-find \
      zip unzip xz-utils file sqlite3 \
      openssh-client rsync dnsutils iputils-ping netcat-openbsd procps sudo \
      locales ca-certificates gh \
 && sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && locale-gen \
 && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
 && rm -rf /var/lib/apt/lists/*

# Claude Code, pnpm and Yarn from npm; uv for Python projects.
RUN npm install -g @anthropic-ai/claude-code pnpm \
 && (command -v yarn >/dev/null || npm install -g yarn) \
 && npm cache clean --force \
 && PIPX_HOME=/opt/pipx PIPX_BIN_DIR=/usr/local/bin pipx install uv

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
