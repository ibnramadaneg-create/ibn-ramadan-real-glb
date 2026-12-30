# IBN RAMADAN Desktop Agent (Windows 10 / 11)

برنامج Windows مستقل وخفيف مبني بـ **Tauri v2 + Rust** يتيح لأي مستخدم ربط جهازه (أو عدة أجهزة) بحسابه في **IBN RAMADAN AI** والتحكم فيه صوتياً أو كتابياً بأمان.

## المزايا الأمنية الأساسية
- **تثبيت بدون صلاحيات Administrator** (`currentUser` / `asInvoker`).
- **لا يحتوي على أي مفاتيح API أو أسرار خادم** (`GEMINI_API_KEY` يبقى على الخادم فقط).
- **توثيق بالمفاتيح المشفّرة**: يُنشئ الجهاز زوج مفاتيح `Ed25519` ويحفظ المفتاح الخاص داخل Windows Credential Manager (DPAPI).
- **ربط OAuth لمرة واحدة**: رمز من 8 خانات صالح لـ 5 دقائق يُوافق عليه المستخدم داخل الموقع (`أجهزتي`).
- **لا يوجد تنفيذ أوامر Shell/PowerShell/CMD عشوائية**: فقط أدوات محددة مسبقاً ومراقبة بصلاحيات.
- **حماية الملفات**: يعمل داخل المجلدات المصرّح بها فقط، والحذف ينقل إلى سلة المحذوفات.
- **إيقاف التحكم الفوري (Kill Switch)**: من الزر الأحمر داخل التطبيق أو أيقونة شريط المهام أو `Ctrl+Shift+Esc` أو من الموقع.

## المتطلبات للبناء على Windows
1. [Rust](https://rustup.rs/) (`stable`) + Visual Studio C++ Build Tools.
2. Node.js 20+.
3. تثبيت التبعيات وبناء الحزمة:
   ```powershell
   npm install
   npm run tauri:build
   ```
   تنتج ملفات التثبيت `NSIS (.exe)` و`MSI` داخل `src-tauri/target/release/bundle/`.

## التوقيع الرقمي وتجاوز تحذير SmartScreen
للمنتجات العامة الموجهة للعملاء في Windows، يُنصح بتوقيع ملفات `.exe` و`.msi` بشهادة **Windows Code Signing OV** (مثل Certum أو SSL.com) عبر GitHub Secrets في مسار `.github/workflows/release-windows.yml`.

## التحديث التلقائي الموقّع
1. ولّد مفاتيح التوقيع:
   ```powershell
   npx tauri signer generate -w ~/.tauri/ibnramadan.key
   ```
2. ضع المفتاح العام داخل `src-tauri/tauri.conf.json` في `plugins.updater.pubkey`.
3. أضف `TAURI_SIGNING_PRIVATE_KEY` و`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` إلى GitHub Secrets.
4. ادفع Tag مثل `agent-v1.0.0` لتجميع ونشر الإصدار عبر `windows-latest`.

## ربط الجهاز بعد التثبيت
1. افتح **IBN RAMADAN Desktop Agent**.
2. أدخل رابط موقع IBN RAMADAN AI واسم الجهاز واضغط **إنشاء رمز ربط**.
3. افتح الموقع → القائمة الجانبية → **أجهزتي** → سجّل الدخول بحساب Google.
4. أدخل الرمز واختر الصلاحيات والمجلدات المسموح بها واضغط **ربط الجهاز**.
