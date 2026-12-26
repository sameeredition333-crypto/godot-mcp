FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip ca-certificates libfontconfig1 libx11-6 libxcursor1 libxinerama1 libxrandr2 libxi6 libgl1 libegl1 libasound2 && rm -rf /var/lib/apt/lists/*
RUN curl -sL -o /tmp/godot.zip https://github.com/godotengine/godot/releases/download/4.8-stable/Godot_v4.8-stable_linux.x86_64.zip \
 && unzip -q /tmp/godot.zip -d /tmp/godot \
 && mv /tmp/godot/Godot_v4.8-stable_linux.x86_64 /usr/local/bin/godot \
 && chmod +x /usr/local/bin/godot && rm -rf /tmp/godot /tmp/godot.zip
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV PORT=7860 GODOT_BIN=/usr/local/bin/godot HOME=/tmp
EXPOSE 7860
CMD ["node", "src/server.js"]
