// Texts of the staff check-in page (/attendance) in English and Arabic. The server answers with a `code`
// (errors and notes); the page shows the text of that code in the chosen language and falls back to the server's English.
const KEY = 'checkin_lang';

export function initialLang() {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'ar' || saved === 'en') return saved;
  } catch { /* storage may be blocked */ }
  const l = (navigator.languages?.[0] || navigator.language || 'en').toLowerCase();
  return l.startsWith('ar') ? 'ar' : 'en';
}

export function saveLang(lang) {
  try { localStorage.setItem(KEY, lang); } catch { /* ignore */ }
}

export const TEXT = {
  en: {
    switchTo: 'العربية',
    title: 'Staff Attendance',
    subtitle: 'Sign in with your school email',
    hours: 'Check-in: 6:00 AM - 1:00 PM. Check-out: 1:30 PM - 2:00 PM.',
    email: 'Email',
    signIn: 'Sign in',
    signingIn: 'Signing in...',
    codeSent: (email) => `A 6-digit code was sent to ${email}`,
    code: 'Verification code',
    verify: 'Verify',
    verifying: 'Verifying...',
    resend: 'Resend code',
    changeEmail: 'Change email',
    tipTitle: 'Did you mistype your email?',
    tipBody: 'Tap the right one:',
    tipUse: 'Use this email',
    attendance: 'Attendance',
    signOut: 'Sign out',
    checkIn: 'Check in',
    checkOut: 'Check out',
    loading: 'Loading...',
    inOk: 'Check-in recorded successfully',
    outOk: 'Check-out recorded successfully',
    todayHours: 'Check-in opens 6:00 AM (until 1:00 PM). Check-out opens 1:30 PM (until 2:00 PM).',
    failed: 'Request failed',
    codes: {
      NETWORK: 'Cannot reach the server',
      BAD_EMAIL: 'Enter a valid email address.',
      TOO_MANY: 'Too many attempts. Wait a minute and try again.',
      NOT_REGISTERED: 'This email is not registered. Check the spelling or ask HR to add it to your record.',
      NOT_REGISTERED_HINT: 'This email is not registered. Did you mean one of the emails below?',
      WAIT_CODE: ({ wait }) => `Please wait ${wait}s before requesting another code.`,
      MAIL_FAILED: 'Could not send the email. Try again later.',
      BAD_CODE_FORMAT: 'Invalid email or code format.',
      CODE_EXPIRED: 'Code expired. Request a new one.',
      CODE_ATTEMPTS: 'Too many attempts. Request a new code.',
      CODE_WRONG: 'Incorrect code.',
      SESSION_EXPIRED: 'Session expired, please sign in again.',
      BAD_ACTION: 'Invalid action.',
      NOT_AVAILABLE: 'Not available right now.',
      ALREADY: 'Already recorded for today.',
      SERVER: 'Server error.',
      IN_DONE: 'Check-in recorded for today.',
      IN_OPENS: 'Check-in opens at 6:00 AM.',
      IN_CLOSED: 'Check-in is closed after 1:00 PM.',
      IN_DAY_CLOSED: 'Attendance is closed for today (6:00 AM - 2:00 PM).',
      OUT_DONE: 'Check-out recorded for today.',
      OUT_DAY_CLOSED: 'Check-out is closed for today.',
      OUT_FIRST: 'Check in first.',
      OUT_OPENS: 'Check-out opens at 1:30 PM.',
    },
  },
  ar: {
    switchTo: 'English',
    title: 'حضور الموظفين',
    subtitle: 'سجّل الدخول ببريدك الإلكتروني المدرسي',
    hours: 'الحضور: من 6:00 ص إلى 1:00 م. الانصراف: من 1:30 م إلى 2:00 م.',
    email: 'البريد الإلكتروني',
    signIn: 'تسجيل الدخول',
    signingIn: 'جارٍ تسجيل الدخول...',
    codeSent: (email) => `تم إرسال رمز مكوّن من 6 أرقام إلى ${email}`,
    code: 'رمز التحقق',
    verify: 'تحقق',
    verifying: 'جارٍ التحقق...',
    resend: 'إعادة إرسال الرمز',
    changeEmail: 'تغيير البريد',
    tipTitle: 'هل أخطأت في كتابة بريدك؟',
    tipBody: 'اضغط على البريد الصحيح:',
    tipUse: 'استخدم هذا البريد',
    attendance: 'الحضور والانصراف',
    signOut: 'تسجيل الخروج',
    checkIn: 'تسجيل الحضور',
    checkOut: 'تسجيل الانصراف',
    loading: 'جارٍ التحميل...',
    inOk: 'تم تسجيل الحضور بنجاح',
    outOk: 'تم تسجيل الانصراف بنجاح',
    todayHours: 'يفتح الحضور 6:00 ص (حتى 1:00 م). يفتح الانصراف 1:30 م (حتى 2:00 م).',
    failed: 'تعذّر تنفيذ الطلب',
    codes: {
      NETWORK: 'تعذّر الاتصال بالخادم',
      BAD_EMAIL: 'أدخل بريدًا إلكترونيًا صحيحًا.',
      TOO_MANY: 'محاولات كثيرة. انتظر دقيقة ثم أعد المحاولة.',
      NOT_REGISTERED: 'هذا البريد غير مسجّل. راجع كتابته أو اطلب من الموارد البشرية إضافته إلى بياناتك.',
      NOT_REGISTERED_HINT: 'هذا البريد غير مسجّل. هل تقصد أحد البريدات الموضحة أدناه؟',
      WAIT_CODE: ({ wait }) => `يرجى الانتظار ${wait} ثانية قبل طلب رمز جديد.`,
      MAIL_FAILED: 'تعذّر إرسال البريد. حاول لاحقًا.',
      BAD_CODE_FORMAT: 'صيغة البريد أو الرمز غير صحيحة.',
      CODE_EXPIRED: 'انتهت صلاحية الرمز. اطلب رمزًا جديدًا.',
      CODE_ATTEMPTS: 'محاولات كثيرة. اطلب رمزًا جديدًا.',
      CODE_WRONG: 'الرمز غير صحيح.',
      SESSION_EXPIRED: 'انتهت الجلسة، سجّل الدخول من جديد.',
      BAD_ACTION: 'إجراء غير صالح.',
      NOT_AVAILABLE: 'غير متاح الآن.',
      ALREADY: 'تم التسجيل بالفعل اليوم.',
      SERVER: 'خطأ في الخادم.',
      IN_DONE: 'تم تسجيل حضورك اليوم.',
      IN_OPENS: 'يفتح تسجيل الحضور الساعة 6:00 صباحًا.',
      IN_CLOSED: 'أُغلق تسجيل الحضور بعد الساعة 1:00 ظهرًا.',
      IN_DAY_CLOSED: 'أُغلق التسجيل لهذا اليوم (من 6:00 ص إلى 2:00 م).',
      OUT_DONE: 'تم تسجيل انصرافك اليوم.',
      OUT_DAY_CLOSED: 'أُغلق تسجيل الانصراف لهذا اليوم.',
      OUT_FIRST: 'سجّل الحضور أولًا.',
      OUT_OPENS: 'يفتح تسجيل الانصراف الساعة 1:30 ظهرًا.',
    },
  },
};

/** The message for a server answer / error, in the chosen language ({ code, message, params, suggestions }). */
export function say(t, err) {
  const code = err?.code === 'NOT_REGISTERED' && err.suggestions?.length ? 'NOT_REGISTERED_HINT' : err?.code;
  const m = t.codes[code];
  if (typeof m === 'function') return m(err.params ?? {});
  return m || err?.message || t.failed;
}
