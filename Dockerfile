# Talkmorphic: Node and these sources, no runtime dependencies. ffmpeg is
FROM node:22-alpine

WORKDIR /app
COPY package.json server.js LICENSE ./
COPY host ./host
COPY lib ./lib
COPY live ./live
COPY studio ./studio
COPY ui ./ui
COPY demo ./demo
COPY words ./words

RUN apk add --no-cache ffmpeg su-exec \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && mkdir -p /data && chown node:node /data
COPY start.sh /usr/local/bin/start.sh

ENV DATA_DIR=/data PORT=3000
VOLUME /data
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/start.sh"]
CMD ["node", "server.js"]
