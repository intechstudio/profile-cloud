# The production image: builds the page and the web component, runs the Node
# server on port 3000. Migrations run when the server starts.
FROM node:24.22.3-alpine AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY . .
# Read at build time by the page and the web component.
ARG PUBLIC_APP_ENV=production
ARG PUBLIC_COMMIT_HASH=
ARG PUBLIC_CREATION_DATE=
ARG PUBLIC_GOOGLE_CLIENT_ID=
ARG WEB_COMPONENT_NAME=profile-cloud-prod
# sync writes .svelte-kit/tsconfig.json, which the web component build reads.
RUN npx svelte-kit sync && npm run build:webcomponent && npm run build && npm prune --omit=dev

FROM node:24.22.3-alpine
WORKDIR /app
ENV NODE_ENV=production
# Image uploads go up to 10 MB; the server's default refuses bodies over
# 512 KB.
ENV BODY_SIZE_LIMIT=10M
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/build build
COPY --from=build /app/public/wc public/wc
COPY --from=build /app/drizzle drizzle
USER node
EXPOSE 3000
CMD ["node", "build"]
