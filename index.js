/**
 * ============================================================================
 *  AHMED AI BOT - مساعد واتساب الذكي المتكامل
 *  يعمل بواسطة Google Gemini API و Baileys و Express
 * ============================================================================
 */

const express = require('express');
const QRCode = require('qrcode');
const pino = require('pino');
const fs = require('fs');
const path = require('path');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    downloadMediaMessage,
    makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');
const { GoogleGenAI } = require('@google/genai');

// ============================================================================
// 1. الإعدادات العامة والمتغيرات البيئية
// ============================================================================
const CONFIG = {
    PORT: process.env.PORT || 3000,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
    MODEL_NAME: 'gemini-2.5-flash',
    AUTH_DIR: path.join(__dirname, 'auth_info'),
    DATA_DIR: path.join(__dirname, 'bot_data'),
    MAX_HISTORY_PER_USER: 20,
    SESSION_TIMEOUT_MS: 1000 * 60 * 60 * 6, // 6 ساعات
    BOT_PREFIX: '!',
    DEFAULT_PERSONA: `أنت مساعد ذكي شخصي متطور ومفيد جداً تعمل عبر واتساب.
    - تتحدث باللغة العربية الفصحى البسيطة أو اللهجة البيضاء الودودة حسب أسلوب المستخدم.
    - إجاباتك دقيقة، منظمة، ومباشرة دون حشو ممل.
    - تستخدم الرموز التعبيرية (الإيموجي) باعتدال لإضفاء طابع حيوي وودود.
    - إذا سُئلت عن من برمجك، أجب بأنك مساعد ذكي مخصص تم تطويره للعمل باحترافية.`
};

// التحقق من وجود مفتاح API
if (!CONFIG.GEMINI_API_KEY) {
    console.error('❌ خطأ فادح: متغير البيئة GEMINI_API_KEY غير موجود!');
    process.exit(1);
}

// تهيئة عميل Gemini
const ai = new GoogleGenAI({ apiKey: CONFIG.GEMINI_API_KEY });

// التأكد من وجود مجلدات البيانات
if (!fs.existsSync(CONFIG.AUTH_DIR)) fs.mkdirSync(CONFIG.AUTH_DIR, { recursive: true });
if (!fs.existsSync(CONFIG.DATA_DIR)) fs.mkdirSync(CONFIG.DATA_DIR, { recursive: true });

// ============================================================================
// 2. إدارة الحالة والذاكرة والإحصائيات
// ============================================================================
const BOT_STATE = {
    connectionStatus: 'disconnected', // disconnected | connecting | qr_ready | connected
    currentQR: null,
    botNumber: null,
    startTime: Date.now(),
    stats: {
        messagesReceived: 0,
        messagesReplied: 0,
        imagesAnalyzed: 0,
        errorsCount: 0
    }
};

/**
 * مدير ذاكرة المحادثات وتفضيلات المستخدمين
 */
class MemoryManager {
    constructor() {
        this.conversations = new Map();
        this.userPersonas = new Map();
        this.mutedUsers = new Set();
        this.rateLimits = new Map();
        this.memoryFile = path.join(CONFIG.DATA_DIR, 'memory_backup.json');
        this.loadFromDisk();

        // حفظ تلقائي كل 5 دقائق وتنظيف الجلسات القديمة
        setInterval(() => {
            this.cleanupOldSessions();
            this.saveToDisk();
        }, 1000 * 60 * 5);
    }

    getHistory(userId) {
        if (!this.conversations.has(userId)) {
            this.conversations.set(userId, {
                messages: [],
                lastActive: Date.now()
            });
        }
        const session = this.conversations.get(userId);
        session.lastActive = Date.now();
        return session.messages;
    }

    addMessage(userId, role, text) {
        const history = this.getHistory(userId);
        history.push({
            role: role === 'user' ? 'user' : 'model',
            parts: [{ text: text }]
        });

        // الحفاظ على الحد الأقصى للذاكرة
        while (history.length > CONFIG.MAX_HISTORY_PER_USER) {
            history.shift();
        }
    }

    clearHistory(userId) {
        this.conversations.delete(userId);
    }

    setPersona(userId, personaText) {
        this.userPersonas.set(userId, personaText);
        this.clearHistory(userId);
    }

    getPersona(userId) {
        return this.userPersonas.get(userId) || CONFIG.DEFAULT_PERSONA;
    }

    resetPersona(userId) {
        this.userPersonas.delete(userId);
        this.clearHistory(userId);
    }

    toggleMute(userId) {
        if (this.mutedUsers.has(userId)) {
            this.mutedUsers.delete(userId);
            return false;
        } else {
            this.mutedUsers.add(userId);
            return true;
        }
    }

    isMuted(userId) {
        return this.mutedUsers.has(userId);
    }

    checkRateLimit(userId) {
        const now = Date.now();
        const userLimit = this.rateLimits.get(userId) || { count: 0, resetTime: now + 60000 };

        if (now > userLimit.resetTime) {
            userLimit.count = 1;
            userLimit.resetTime = now + 60000;
            this.rateLimits.set(userId, userLimit);
            return true;
        }

        if (userLimit.count >= 15) {
            return false; // بحد أقصى 15 رسالة في الدقيقة لكل مستخدم
        }

        userLimit.count++;
        this.rateLimits.set(userId, userLimit);
        return true;
    }

    cleanupOldSessions() {
        const now = Date.now();
        for (const [userId, session] of this.conversations.entries()) {
            if (now - session.lastActive > CONFIG.SESSION_TIMEOUT_MS) {
                this.conversations.delete(userId);
            }
        }
    }

    saveToDisk() {
        try {
            const data = {
                personas: Object.fromEntries(this.userPersonas),
                muted: Array.from(this.mutedUsers)
            };
            fs.writeFileSync(this.memoryFile, JSON.stringify(data, null, 2));
        } catch (err) {
            console.error('فشل حفظ النسخة الاحتياطية:', err.message);
        }
    }

    loadFromDisk() {
        try {
            if (fs.existsSync(this.memoryFile)) {
                const raw = fs.readFileSync(this.memoryFile, 'utf8');
                const data = JSON.parse(raw);
                if (data.personas) {
                    this.userPersonas = new Map(Object.entries(data.personas));
                }
                if (data.muted) {
                    this.mutedUsers = new Set(data.muted);
                }
            }
        } catch (err) {
            console.error('فشل استرجاع النسخة الاحتياطية:', err.message);
        }
    }
}

const memory = new MemoryManager();

// ============================================================================
// 3. محرك الذكاء الاصطناعي (Gemini AI Service)
// ============================================================================
class GeminiService {
    /**
     * توليد رد نصي مع مراعاة سياق المحادثة السابقة
     */
    static async generateTextResponse(userId, userMessage) {
        try {
            const history = memory.getHistory(userId);
            const systemInstruction = memory.getPersona(userId);

            // تجهيز محتوى المحادثة
            const contents = [
                ...history,
                {
                    role: 'user',
                    parts: [{ text: userMessage }]
                }
            ];

            const response = await ai.models.generateContent({
                model: CONFIG.MODEL_NAME,
                contents: contents,
                config: {
                    systemInstruction: systemInstruction,
                    temperature: 0.7,
                    topP: 0.95,
                    maxOutputTokens: 2048
                }
            });

            const replyText = response.text;
            if (!replyText) {
                throw new Error('استجابة فارغة من النموذج');
            }

            // حفظ السؤال والإجابة في ذاكرة المستخدم
            memory.addMessage(userId, 'user', userMessage);
            memory.addMessage(userId, 'model', replyText);

            return replyText;
        } catch (error) {
            console.error('❌ خطأ في Gemini Text:', error);
            BOT_STATE.stats.errorsCount++;
            return 'عذراً، واجهت مشكلة تقنية بسيطة أثناء معالجة طلبك. حاول مرة أخرى بعد لحظات 🙏';
        }
    }

    /**
     * تحليل الصور المرسلة مع أو بدون نص مصاحب
     */
    static async analyzeImage(userId, imageBuffer, mimeType, caption) {
        try {
            const systemInstruction = memory.getPersona(userId);
            const prompt = caption && caption.trim().length > 0
                ? caption
                : 'اشرح محتوى هذه الصورة بالتفصيل وبأسلوب واضح ومفيد.';

            const base64Image = imageBuffer.toString('base64');

            const response = await ai.models.generateContent({
                model: CONFIG.MODEL_NAME,
                contents: [
                    {
                        role: 'user',
                        parts: [
                            { text: prompt },
                            {
                                inlineData: {
                                    data: base64Image,
                                    mimeType: mimeType || 'image/jpeg'
                                }
                            }
                        ]
                    }
                ],
                config: {
                    systemInstruction: systemInstruction,
                    temperature: 0.6
                }
            });

            const replyText = response.text;
            BOT_STATE.stats.imagesAnalyzed++;

            // تسجيل ملخص الصورة في الذاكرة لمتابعة الحديث عنها لاحقاً
            memory.addMessage(userId, 'user', `[أرسل المستخدم صورة] ${prompt}`);
            memory.addMessage(userId, 'model', replyText);

            return replyText;
        } catch (error) {
            console.error('❌ خطأ في تحليل الصورة:', error);
            BOT_STATE.stats.errorsCount++;
            return 'عذراً، لم أتمكن من قراءة هذه الصورة. تأكد من أنها صورة واضحة وحاول مجدداً.';
        }
    }
}

// ============================================================================
