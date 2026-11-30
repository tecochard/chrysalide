# syntax=docker/dockerfile:1
FROM rust:1.95.0-bookworm AS rust

FROM node:24-bookworm AS build
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
ENV CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup
ENV PATH=/usr/local/cargo/bin:$PATH

RUN rustup target add wasm32-unknown-unknown \
    && cargo install wasm-bindgen-cli --version 0.2.130 --locked

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY prepare.mjs tauri.conf.json ./
COPY icons/icon.png icons/
COPY frontend/detector.mjs frontend/
COPY src/engine.rs src/
COPY static/ static/
COPY licenses/ licenses/
COPY web/ web/
RUN npm run build:web

FROM scratch
COPY --from=build /app/dist-web/ /
