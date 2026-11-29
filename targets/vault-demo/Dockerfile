FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

COPY forge.bin /usr/local/bin/forge.bin
COPY solc /usr/local/bin/solc
COPY forge-wrapper /usr/local/bin/forge
COPY runtime/ /usr/local/lib/host-runtime/

RUN chmod 0555 /usr/local/bin/forge /usr/local/bin/forge.bin /usr/local/bin/solc \
    && find /usr/local/lib/host-runtime -type d -exec chmod 0555 {} + \
    && find /usr/local/lib/host-runtime -type f -exec chmod 0444 {} + \
    && chmod 0555 /usr/local/lib/host-runtime/ld-linux-x86-64.so.2

USER 65532:65532
WORKDIR /scope
