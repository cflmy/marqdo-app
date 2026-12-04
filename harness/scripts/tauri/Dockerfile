# MQDH Tauri Linux build image (app-owned; not a shared ecosystem image).
#
# Base is the same Debian 12 / glibc 2.36 line the deb is built on. `debs/` and
# `lists/` are populated by scripts/tauri/build-image.sh from the pinned Debian
# bookworm package set so the image build itself needs no apt network access.
FROM node:24.22.3-bookworm
COPY lists/ /var/lib/apt/lists/
COPY debs/ /tmp/debs/
RUN cp /tmp/debs/*.deb /var/cache/apt/archives/ \
    && apt-get install -y --no-install-recommends --no-download \
        libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev \
        patchelf pkg-config build-essential file \
    && rm -rf /tmp/debs /var/lib/apt/lists/*
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo
RUN curl -sSf --retry 3 https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain 1.100.0 \
    && /opt/cargo/bin/cargo --version
ENV PATH=/opt/cargo/bin:$PATH
RUN npm i -g @tauri-apps/cli@2.13.0 && tauri --version
WORKDIR /work
