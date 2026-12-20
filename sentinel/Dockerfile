# syntax=docker/dockerfile:1
FROM --platform=linux/arm64 golang:1.24-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY . .
RUN CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o /out/sentinel ./cmd/sentinel

FROM --platform=linux/arm64 gcr.io/distroless/static-debian12:nonroot
COPY --from=builder /out/sentinel /sentinel
USER 65532:65532
EXPOSE 8081 8083
ENTRYPOINT ["/sentinel"]
