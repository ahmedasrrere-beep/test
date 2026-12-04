FROM node:20-slim

WORKDIR /app

# نسخ ملفات الحزم أولاً لتسريع البناء
COPY package*.json ./

# تثبيت المكتبات الرسمية
RUN npm install --legacy-peer-deps

# نسخ باقي ملفات المشروع
COPY . .

# إنشاء مجلد لحفظ جلسة واتساب
RUN mkdir -p /app/auth_info

EXPOSE 3000

CMD ["npm", "start"]
