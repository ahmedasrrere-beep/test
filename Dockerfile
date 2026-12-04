FROM node:20-slim

# تثبيت أداة git المطلوبة لمكتبات واتساب
RUN apt-get update && apt-get install -y git && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./

RUN npm install --legacy-peer-deps

COPY . .

RUN mkdir -p /app/auth_info /app/bot_data

EXPOSE 3000

CMD ["npm", "start"]
