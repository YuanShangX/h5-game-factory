FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1
RUN mkdir -p /etc/ssl/certs \
    && node -e "require('node:fs').writeFileSync('/etc/ssl/certs/ca-certificates.crt', require('node:tls').rootCertificates.join('\\n') + '\\n')" \
    && sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates chromium python3 python3-pip python3-venv wget \
    && rm -rf /var/lib/apt/lists/*
RUN wget -q https://packages.microsoft.com/config/debian/12/packages-microsoft-prod.deb -O /tmp/packages-microsoft-prod.deb \
    && dpkg -i /tmp/packages-microsoft-prod.deb \
    && rm /tmp/packages-microsoft-prod.deb \
    && apt-get update \
    && apt-get install -y --no-install-recommends powershell \
    && rm -rf /var/lib/apt/lists/* \
    && ln -sf /usr/bin/pwsh /usr/local/bin/powershell.exe
COPY package.json ./
COPY package-lock.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
RUN npm ci
COPY source/skills/h5-mobile-game-production/scripts/requirements.txt /tmp/game-requirements.txt
RUN python3 -m venv /opt/factory-venv
ENV PATH="/opt/factory-venv/bin:${PATH}"
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir -r /tmp/game-requirements.txt \
    && python -m playwright install chromium
COPY server ./server
COPY web ./web
COPY source ./source
COPY scripts ./scripts
RUN ln -sf /usr/local/bin/node /usr/local/bin/node.exe \
    && npm install --no-save --os=linux --cpu=x64 @img/sharp-linux-x64 @img/sharp-libvips-linux-x64 \
    && node scripts/build-three-vendor.mjs \
    && npm run db:generate \
    && npm run build

FROM base AS server
ENV NODE_ENV=production
ENV AGENT_EXECUTION_MODE=host-bridge
CMD ["npm", "run", "start", "--workspace", "server"]

FROM base AS web
ENV NODE_ENV=production
CMD ["npm", "run", "preview", "--workspace", "web", "--", "--host", "0.0.0.0"]
