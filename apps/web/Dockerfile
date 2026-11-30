# The one public service: the built frontend, plus a proxy to the private API and sign-in service,
# so the browser sees a single address and the sign-in cookie reaches both.
# Build from apps/web:  docker build --build-arg PUBLIC_URL=https://erp.example.com -t heyyerp-web .
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# The address the browser uses; it is compiled into the app, so changing it needs a new build.
ARG PUBLIC_URL
RUN test -n "$PUBLIC_URL" || (echo "PUBLIC_URL is required, for example https://erp.example.com" && exit 1)
RUN VITE_API_URL="$PUBLIC_URL" VITE_AUTH_URL="$PUBLIC_URL" npm run build

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
EXPOSE 8080
