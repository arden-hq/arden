ARG ARDEN_RUNTIME
ARG GAIA2_HERMES
FROM ${ARDEN_RUNTIME} AS arden
FROM ${GAIA2_HERMES}

# Inherit Meta's init, daemon, sandbox, prompt renderer and socket adapter.
# Only the agent process changes in this separately tagged image.
COPY --from=arden /usr/local/bin/node /usr/local/bin/arden-node
COPY --from=arden /opt/arden/ /opt/arden/
COPY gaia2-arden.sh /opt/entrypoint.sh
