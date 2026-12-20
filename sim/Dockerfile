FROM docker:27-dind

RUN apk add --no-cache \
    bash \
    ca-certificates \
    curl \
    git \
    jq \
    openssl \
    sqlite \
    tzdata

RUN mkdir -p \
    /srv/sunday/repo \
    /srv/sunday/apps \
    /srv/sunday/data/uploads \
    /srv/sunday/data/backups \
    /srv/sunday/data/apps \
    /srv/sunday/data/sentinel-logs \
    /srv/sunday/data/ops \
    /srv/sunday/workspace/templates \
    /srv/sunday/workspace/apps \
    /srv/sunday/workspace/sunday-staging \
    /etc/sunday/secrets \
    /etc/letsencrypt/live/sunday \
    /var/www/certbot

COPY --chown=root:root . /srv/sunday/repo-image
COPY sim/entrypoint.sh /usr/local/bin/sunday-vm-entrypoint
RUN chmod +x /usr/local/bin/sunday-vm-entrypoint

EXPOSE 80 443
VOLUME ["/var/lib/docker", "/srv/sunday/data", "/etc/sunday/secrets"]
ENTRYPOINT ["/usr/local/bin/sunday-vm-entrypoint"]
