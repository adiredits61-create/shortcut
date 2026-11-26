# ShortCut — ממשק לקליפינג אוטומטי

ממשק פשוט ונוח מעל [OpenShorts](https://github.com/mutonby/openshorts) (קוד פתוח, MIT):
מדביקים קישור לסרטון ארוך (או מעלים קובץ), והמערכת מתמללת, מוצאת את הרגעים עם
הפוטנציאל הוויראלי הגבוה ביותר, נותנת לכל אחד ציון 0–100, וחותכת אותם לקליפים
אנכיים עם מעקב פנים, כתוביות וכותרת הוק.

## מה יש בממשק

- **קישור או קובץ**: הדבקה מהלוח, גרירת קובץ לכל מקום בדף, העלאה עם אחוזי התקדמות.
- **הגדרות חיתוך**: כמה קליפים, אורך כל קליפ, פורמט (9:16 / 1:1 / 16:9), סוג מסגור
  (אוטומטי, מעקב פנים, שני דוברים, מסך + מציג), כתוביות, זום דינמי, וכותרת הוק עם 7 סגנונות.
  ההגדרות נשמרות לפעם הבאה.
- **התקדמות חיה**: שלבים (תור, הורדה, תמלול, זיהוי רגעים, חיתוך), זמן, מקום בתור,
  והקליפים מופיעים אחד-אחד ברגע שהם מוכנים. לוג מלא בלחיצה.
- **תוצאות**: כל קליפ עם נגן, דירוג (#1, #2…), ציון ויראליות, הסבר "למה זה עובד",
  טקסט ההוק, זמנים במקור (וקישור לרגע ב-YouTube), הורדה, וכותרות ותיאורים מוכנים
  ל-YouTube Shorts, TikTok ו-Instagram עם כפתור העתקה. מיון לפי ציון או לפי סדר בסרטון,
  והורדת הכל כ-ZIP.
- **היסטוריה**: כל העבודות נשמרות בדפדפן; אפשר לחזור לעבודה גם אחרי סגירת הדף.
- **שגיאות ברורות בעברית**: מפתח חסר, קישור לפלייליסט, סרטון קצר מדי, חסימה של YouTube ועוד.
- **מצב הדגמה**: `http://localhost:8080/?demo` מראה את כל הזרימה בלי שרת.

## התקנה (פעם אחת)

צריך רק [Docker Desktop](https://www.docker.com/products/docker-desktop/) ומפתח
Google Gemini חינמי מ-[AI Studio](https://aistudio.google.com/app/apikey).

**Windows**: לחיצה כפולה על `start.bat`.
**Mac / Linux**: `./start.sh`

הסקריפט שואל את מפתח ה-Gemini, בונה הכל ופותח את הדפדפן ב-<http://localhost:8080>.
הבנייה הראשונה לוקחת 10–20 דקות (ספריות Python ומודלים); אחרי זה ההפעלה מיידית.

או ידנית:

```bash
cp .env.example .env        # ולמלא GEMINI_API_KEY
docker compose up -d --build
```

אפשר גם להשאיר את `GEMINI_API_KEY` ריק ולהדביק את המפתח בממשק (גלגל השיניים → הגדרות).

## שימוש יומיומי

| פעולה | פקודה |
|---|---|
| הפעלה | `docker compose up -d` |
| עצירה | `docker compose down` |
| עדכון OpenShorts לגרסה האחרונה | `docker compose build --no-cache backend && docker compose up -d` |
| לוגים של השרת | `docker compose logs -f backend` |

הקליפים נשמרים בשרת יממה אחת (`JOB_RETENTION_SECONDS` ב-`.env`), אז כדאי להוריד את מה שחשוב.

## מהירות

על מעבד רגיל, סרטון של 8 דקות לוקח בערך 5–8 דקות. עם כרטיס NVIDIA זה בערך דקה:

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --build
```

ובקובץ `.env`: `WHISPER_MODEL=large-v3-turbo`, `WHISPER_DEVICE=cuda`, `WHISPER_COMPUTE=float16`, `FFMPEG_ENCODER=auto`.

## בעיות נפוצות

- **"השרת לא מחובר"**: השרת עוד נבנה או עולה. `docker compose ps` ו-`docker compose logs -f backend`.
- **YouTube חוסם ("not a bot")**: הוסף `YOUTUBE_COOKIES` ב-`.env`, או הורד את הסרטון והעלה כקובץ.
- **עברית לא מדויקת בכתוביות**: ב-`.env` שנה ל-`WHISPER_MODEL=medium` (איטי יותר, מדויק יותר).
- **בלי Gemini בכלל**: אפשר להריץ מודל מקומי (Ollama) עם `LLM_BASE_URL` ו-`LLM_MODEL` ב-`.env`.

## מבנה

```
shortcut/
├── web/                  הממשק (HTML/CSS/JS, בלי build)
├── nginx/                מגיש את הממשק ומעביר /api ו-/videos לשרת
├── Dockerfile            קונטיינר הממשק
├── docker-compose.yml    השרת (נבנה ישירות מ-GitHub של OpenShorts) + הממשק
├── docker-compose.gpu.yml
├── .env.example
└── start.sh / start.bat
```

הממשק מדבר רק עם ה-API הציבורי של OpenShorts (`/api/process`, `/api/status/{id}`,
`/api/jobs/{id}/download-all`, `/videos/...`), כך שהוא עובד גם מול שרת OpenShorts
שכבר רץ: פשוט פתחו את `web/index.html` והגדירו בהגדרות את כתובת השרת (למשל `http://localhost:8000`).
