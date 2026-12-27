FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node docs ./docs
COPY --chown=node:node server ./server
RUN install -d -o node -g node /app/data
USER node
ENV HOST=0.0.0.0 PORT=4173 DAYMARK_DB=/app/data/daymark.sqlite
EXPOSE 4173
CMD ["node", "server/http.mjs"]
