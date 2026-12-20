# syntax=docker/dockerfile:1
FROM --platform=linux/arm64 golang:1.24-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY . .
RUN CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o /out/deployer ./cmd/deployer

FROM --platform=linux/arm64 gcr.io/distroless/static-debian12:nonroot
COPY --from=builder /out/deployer /deployer
EXPOSE 8082
ENTRYPOINT ["/deployer"]
