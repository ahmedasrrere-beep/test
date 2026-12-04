FROM node:20-slim

# تثبيت أدوات النظام المطلوبة لبناء الحزم والتعامل مع Git
RUN apt-get update && apt-get install -y \
    git \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./

# تثبيت المكتبات مع طباعة الأخطاء فقط لو وجدت
RUN npm install --legacy-peer-deps --loglevel=error

COPY . .

RUN mkdir -p /app/auth_info /app/bot_data

EXPOSE 3000

CMD ["npm", "start"]
