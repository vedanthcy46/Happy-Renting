'use strict';

/**
 * backend i18n.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Centralized, language-aware string resolution for the backend so that push
 * notifications, emails, WhatsApp templates and AI follow the user's
 * `preferredLanguage` (default 'en'). Supported languages:
 *   en (English), kn (Kannada), hi (Hindi), ta (Tamil), te (Telugu), ml (Malayalam)
 *
 * Design notes:
 *  - Lightweight, dependency-free (no i18next on the server).
 *  - Keys are flat strings with {{placeholder}} tokens substituted by `t`.
 *  - `t(key, { variables }, language)` resolves a key across all languages and
 *    substitutes {{placeholder}} tokens so callers never hardcode user-facing text.
 *  - Missing language always degrades gracefully to English, then to the key.
 */

const SUPPORTED_LANGUAGES = ['en', 'kn', 'hi', 'ta', 'te', 'ml'];

const DICTIONARY = {
  /* ── Rent reminders & payments ─────────────────────────────────── */
  'reminder.dueTomorrow.title': {
    en: 'Rent Due Tomorrow',
    kn: 'ನಾಳೆ ಬಾಡಿಗೆ ಗಡುವು',
    hi: 'कल किराया देय है',
    ta: 'நாளை வாடகை செலுத்த வேண்டும்',
    te: 'రేపు అద్దె చెల్లించాలి',
    ml: 'നാളെ വാടക നൽകണം',
  },
  'reminder.dueTomorrow.body': {
    en: 'Rent of ₹{{amount}} for {{month}} is due tomorrow.',
    kn: '{{month}} ತಿಂಗಳ ಬಾಡಿಗೆ ₹{{amount}} ನಾಳೆ ಗಡುವು.',
    hi: '{{month}} का ₹{{amount}} किराया कल देय है।',
    ta: '{{month}} மாத வாடகை ₹{{amount}} நாளை செலுத்த வேண்டும்.',
    te: '{{month}} నెల అద్దె ₹{{amount}} రేపు చెల్లించాలి.',
    ml: '{{month}} മാസത്തെ ₹{{amount}} വാടക നാളെ നൽകണം.',
  },
  'reminder.dueToday.title': {
    en: 'Rent Due Today',
    kn: 'ಇಂದು ಬಾಡಿಗೆ ಗಡುವು',
    hi: 'आज किराया देय है',
    ta: 'இன்று வாடகை செலுத்த வேண்டும்',
    te: 'ఈరోజు అద్దె చెల్లించాలి',
    ml: 'ഇന്ന് വാടക നൽകണം',
  },
  'reminder.dueToday.body': {
    en: 'Rent of ₹{{amount}} for {{month}} is due today.',
    kn: '{{month}} ತಿಂಗಳ ಬಾಡಿಗೆ ₹{{amount}} ಇಂದು ಗಡುವು.',
    hi: '{{month}} का ₹{{amount}} किराया आज देय है।',
    ta: '{{month}} மாத வாடகை ₹{{amount}} இன்று செலுத்த வேண்டும்.',
    te: '{{month}} నెల అద్దె ₹{{amount}} ఈరోజు చెల్లించాలి.',
    ml: '{{month}} മാസത്തെ ₹{{amount}} വാടക ഇന്ന് നൽകണം.',
  },
  'reminder.overdue.title': {
    en: 'Rent Overdue',
    kn: 'ಬಾಡಿಗೆ ವಿಳಂಬವಾಗಿದೆ',
    hi: 'किराया अतिदेय है',
    ta: 'வாடகை நிலுவை',
    te: 'అద్దె బాకీ',
    ml: 'വാടക കുടിശ്ശിക',
  },
  'reminder.overdue.body': {
    en: 'Your rent of ₹{{amount}} for {{month}} is overdue. Please pay at the earliest.',
    kn: '{{month}} ತಿಂಗಳ ಬಾಡಿಗೆ ₹{{amount}} ವಿಳಂಬವಾಗಿದೆ. ದಯವಿಟ್ಟು ಸಾಧ್ಯವಾದಷ್ಟು ಬೇಗ ಪಾವತಿಸಿ.',
    hi: '{{month}} का ₹{{amount}} किराया अतिदेय है। कृपया जल्द से जल्द भुगतान करें।',
    ta: '{{month}} மாத வாடகை ₹{{amount}} நிலுவையில் உள்ளது. தயவுசெய்து விரைவில் செலுத்தவும்.',
    te: '{{month}} నెల అద్దె ₹{{amount}} బాకీ ఉంది. దయచేసి వీలైనంత త్వరగా చెల్లించండి.',
    ml: '{{month}} മാസത്തെ ₹{{amount}} വാടക കുടിശ്ശികയാണ്. ദയവായി ഉടൻ നൽകുക.',
  },
  'reminder.rentReminder.title': {
    en: 'Rent Reminder',
    kn: 'ಬಾಡಿಗೆ ಜ್ಞಾಪನೆ',
    hi: 'किराया अनुस्मारक',
    ta: 'வாடகை நினைவூட்டல்',
    te: 'అద్దె రిమైండర్',
    ml: 'വാടക ഓർമ്മപ്പെടുത്തൽ',
  },
  'reminder.rentReminder.body': {
    en: 'Your rent of ₹{{amount}} for {{month}} is still pending. Please pay at the earliest.',
    kn: '{{month}} ತಿಂಗಳ ಬಾಡಿಗೆ ₹{{amount}} ಇನ್ನೂ ಬಾಕಿ ಇದೆ. ದಯವಿಟ್ಟು ಸಾಧ್ಯವಾದಷ್ಟು ಬೇಗ ಪಾವತಿಸಿ.',
    hi: '{{month}} का ₹{{amount}} किराया अभी भी बकाया है। कृपया जल्द से जल्द भुगतान करें।',
    ta: '{{month}} மாத வாடகை ₹{{amount}} இன்னும் நிலுவையில் உள்ளது. தயவுசெய்து விரைவில் செலுத்தவும்.',
    te: '{{month}} నెల అద్దె ₹{{amount}} ఇంకా బాకీ ఉంది. దయచేసి వీలైనంత త్వరగా చెల్లించండి.',
    ml: '{{month}} മാസത്തെ ₹{{amount}} വാടക ഇനിയും ബാക്കിയുണ്ട്. ദയവായി ഉടൻ നൽകുക.',
  },
  'bill.generated.title': {
    en: 'New Rent Bill',
    kn: 'ಹೊಸ ಬಾಡಿಗೆ ಬಿಲ್',
    hi: 'नया किराया बिल',
    ta: 'புதிய வாடகை பில்',
    te: 'కొత్త అద్దె బిల్లు',
    ml: 'പുതിയ വാടക ബിൽ',
  },
  'bill.generated.body': {
    en: 'Your bill of ₹{{amount}} for {{month}} is ready.',
    kn: 'ನಿಮ್ಮ {{month}} ತಿಂಗಳ ₹{{amount}} ಬಿಲ್ ಸಿದ್ಧವಾಗಿದೆ.',
    hi: 'आपका {{month}} का ₹{{amount}} का बिल तैयार है।',
    ta: 'உங்கள் {{month}} மாத ₹{{amount}} பில் தயாராக உள்ளது.',
    te: 'మీ {{month}} నెల ₹{{amount}} బిల్లు సిద్ధంగా ఉంది.',
    ml: 'നിങ്ങളുടെ {{month}} മാസത്തെ ₹{{amount}} ബിൽ തയ്യാറാണ്.',
  },
  'payment.received.title': {
    en: 'Payment Received',
    kn: 'ಪಾವತಿ ಸ್ವೀಕರಿಸಲಾಗಿದೆ',
    hi: 'भुगतान प्राप्त हुआ',
    ta: 'கட்டணம் பெறப்பட்டது',
    te: 'చెల్లింపు అందింది',
    ml: 'പണമടവ് സ്വീകരിച്ചു',
  },
  'payment.received.tenantBody': {
    en: 'We received your payment of ₹{{amount}} for {{month}}. Thank you!',
    kn: '{{month}} ತಿಂಗಳ ನಿಮ್ಮ ₹{{amount}} ಪಾವತಿ ಸ್ವೀಕರಿಸಲಾಗಿದೆ. ಧನ್ಯವಾದಗಳು!',
    hi: '{{month}} के लिए आपका ₹{{amount}} का भुगतान प्राप्त हुआ। धन्यवाद!',
    ta: '{{month}} மாதத்திற்கான உங்கள் ₹{{amount}} கட்டணம் பெறப்பட்டது. நன்றி!',
    te: '{{month}} నెలకు మీ ₹{{amount}} చెల్లింపు అందింది. ధన్యవాదాలు!',
    ml: '{{month}} മാസത്തെ നിങ്ങളുടെ ₹{{amount}} പണമടവ് ലഭിച്ചു. നന്ദി!',
  },
  'payment.received.ownerBody': {
    en: '{{tenant}} paid ₹{{amount}} for {{month}}.',
    kn: '{{tenant}} ಅವರು {{month}} ತಿಂಗಳಿಗೆ ₹{{amount}} ಪಾವತಿಸಿದ್ದಾರೆ.',
    hi: '{{tenant}} ने {{month}} के लिए ₹{{amount}} का भुगतान किया।',
    ta: '{{tenant}} {{month}} மாதத்திற்கு ₹{{amount}} செலுத்தினார்.',
    te: '{{tenant}} {{month}} నెలకు ₹{{amount}} చెల్లించారు.',
    ml: '{{tenant}} {{month}} മാസത്തേക്ക് ₹{{amount}} നൽകി.',
  },
  'bill.draftsReady.title': {
    en: 'Bills Ready to Publish',
    kn: 'ಬಿಲ್‌ಗಳು ಪ್ರಕಟಿಸಲು ಸಿದ್ಧ',
    hi: 'बिल प्रकाशित करने के लिए तैयार',
    ta: 'பில்கள் வெளியிடத் தயார்',
    te: 'బిల్లులు ప్రచురించడానికి సిద్ధం',
    ml: 'ബില്ലുകൾ പ്രസിദ്ധീകരിക്കാൻ തയ്യാർ',
  },
  'bill.draftsReady.body': {
    en: '{{count}} draft bill(s) for {{month}} are ready. Review and publish them so tenants can pay by the 5th.',
    kn: '{{month}} ತಿಂಗಳ {{count}} ಕರಡು ಬಿಲ್(ಗಳು) ಸಿದ್ಧವಾಗಿವೆ. ಬಾಡಿಗೆದಾರರು 5ನೇ ತಾರೀಖಿನೊಳಗೆ ಪಾವತಿಸಲು ಪರಿಶೀಲಿಸಿ ಪ್ರಕಟಿಸಿ.',
    hi: '{{month}} के {{count}} ड्राफ्ट बिल तैयार हैं। समीक्षा कर प्रकाशित करें ताकि किराएदार 5 तारीख तक भुगतान कर सकें।',
    ta: '{{month}} மாதத்திற்கான {{count}} வரைவு பில்(கள்) தயார். வாடகைதாரர்கள் 5ஆம் தேதிக்குள் செலுத்த மதிப்பாய்வு செய்து வெளியிடவும்.',
    te: '{{month}} నెలకు {{count}} డ్రాఫ్ట్ బిల్లు(లు) సిద్ధంగా ఉన్నాయి. అద్దెదారులు 5వ తేదీలోగా చెల్లించేలా సమీక్షించి ప్రచురించండి.',
    ml: '{{month}} മാസത്തെ {{count}} ഡ്രാഫ്റ്റ് ബിൽ(കൾ) തയ്യാറാണ്. വാടകക്കാർക്ക് 5-ാം തീയതിക്കകം അടയ്ക്കാൻ പരിശോധിച്ച് പ്രസിദ്ധീകരിക്കുക.',
  },
  'payment.verified.title': {
    en: 'Rent Payment Verified',
    kn: 'ಬಾಡಿಗೆ ಪಾವತಿ ದೃಢೀಕರಿಸಲಾಗಿದೆ',
    hi: 'किराया भुगतान सत्यापित किया गया',
    ta: 'வாடகை செலுத்தம் சரிபார்க்கப்பட்டது',
    te: 'అద్దె చెల్లింపు ధృవీకరించబడింది',
    ml: 'വാടക നൽകൽ സ്ഥിരീകരിച്ചു',
  },
  'payment.issue.title': {
    en: 'Rent Payment Issue',
    kn: 'ಬಾಡಿಗೆ ಪಾವತಿ ಸಮಸ್ಯೆ',
    hi: 'किराया भुगतान में समस्या',
    ta: 'வாடகை செலுத்தத்தில் சிக்கல்',
    te: 'అద్దె చెల్లింపులో సమస్య',
    ml: 'വാടക നൽകലിൽ പ്രശ്നം',
  },
  'payment.body.recorded': {
    en: 'Your payment of ₹{{amount}} for {{month}} has been recorded.',
    kn: '{{month}} ತಿಂಗಳ ಬಾಡಿಗೆ ₹{{amount}} ಪಾವತಿ ದಾಖಲಿಸಲಾಗಿದೆ.',
    hi: '{{month}} का ₹{{amount}} भुगतान दर्ज कर लिया गया है।',
    ta: '{{month}} மாத வாடகை ₹{{amount}} உங்கள் செலுத்தம் பதிவு செய்யப்பட்டது.',
    te: '{{month}} నెల అద్దె ₹{{amount}} చెల్లింపు నమోదు చేయబడింది.',
    ml: '{{month}} മാസത്തെ ₹{{amount}} വാടക നൽകൽ രേഖപ്പെടുത്തിയിരിക്കുന്നു.',
  },

  /* ── complaints ───────────────────────────────────────────────── */
  'complaint.new.title': {
    en: 'New Complaint',
    kn: 'ಹೊಸ ದೂರು',
    hi: 'नई शिकायत',
    ta: 'புதிய புகார்',
    te: 'కొత్త ఫిర్యాదు',
    ml: 'പുതിയ പരാതി',
  },
  'complaint.new.body': {
    en: '{{title}}',
    kn: '{{title}}',
    hi: '{{title}}',
    ta: '{{title}}',
    te: '{{title}}',
    ml: '{{title}}',
  },
  'complaint.resolved.title': {
    en: 'Complaint Resolved',
    kn: 'ದೂರು ಪರಿಹರಿಸಲಾಗಿದೆ',
    hi: 'शिकायत हल हो गई',
    ta: 'புகார் தீர்க்கப்பட்டது',
    te: 'ఫిర్యాదు పరిష్కరించబడింది',
    ml: 'പരാതി പരിഹരിച്ചു',
  },

  /* ── push notifications (complaints, payments, tenancy, deletion, drafts) ── */
  'complaint.resolved.body': {
    en: 'Your complaint "{{title}}" has been resolved.',
    kn: 'ನಿಮ್ಮ ದೂರು "{{title}}" ಪರಿಹರಿಸಲಾಗಿದೆ.',
    hi: 'आपकी शिकायत "{{title}}" हल हो गई है।',
    ta: 'உங்கள் புகார் "{{title}}" தீர்க்கப்பட்டது.',
    te: 'మీ ఫిర్యాదు "{{title}}" పరిష్కరించబడింది.',
    ml: 'നിങ്ങളുടെ പരാതി "{{title}}" പരിഹരിച്ചു.',
  },
  'complaint.comment.ownerTitle': {
    en: 'New Comment on Complaint',
    kn: 'ದೂರಿನ ಮೇಲೆ ಹೊಸ ಕಾಮೆಂಟ್',
    hi: 'शिकायत पर नई टिप्पणी',
    ta: 'புகாரில் புதிய கருத்து',
    te: 'ఫిర్యాదుపై కొత్త వ్యాఖ్య',
    ml: 'പരാതിയിൽ പുതിയ അഭിപ്രായം',
  },
  'complaint.comment.tenantTitle': {
    en: 'New Comment on Your Complaint',
    kn: 'ನಿಮ್ಮ ದೂರಿನ ಮೇಲೆ ಹೊಸ ಕಾಮೆಂಟ್',
    hi: 'आपकी शिकायत पर नई टिप्पणी',
    ta: 'உங்கள் புகாரில் புதிய கருத்து',
    te: 'మీ ఫిర్యాదుపై కొత్త వ్యాఖ్య',
    ml: 'നിങ്ങളുടെ പരാതിയിൽ പുതിയ അഭിപ്രായം',
  },
  'complaint.comment.body': {
    en: '{{name}} commented: {{message}}',
    kn: '{{name}} ಕಾಮೆಂಟ್ ಮಾಡಿದ್ದಾರೆ: {{message}}',
    hi: '{{name}} ने टिप्पणी की: {{message}}',
    ta: '{{name}} கருத்து தெரிவித்தார்: {{message}}',
    te: '{{name}} వ్యాఖ్యానించారు: {{message}}',
    ml: '{{name}} അഭിപ്രായം രേഖപ്പെടുത്തി: {{message}}',
  },
  'payment.proof.title': {
    en: 'Payment Proof Uploaded',
    kn: 'ಪಾವತಿ ಪುರಾವೆ ಅಪ್‌ಲೋಡ್ ಆಗಿದೆ',
    hi: 'भुगतान प्रमाण अपलोड किया गया',
    ta: 'கட்டண ஆதாரம் பதிவேற்றப்பட்டது',
    te: 'చెల్లింపు రుజువు అప్‌లోడ్ చేయబడింది',
    ml: 'പണമടവ് തെളിവ് അപ്‌ലോഡ് ചെയ്തു',
  },
  'payment.proof.body': {
    en: '{{tenant}} uploaded a payment proof of ₹{{amount}}.',
    kn: '{{tenant}} ಅವರು ₹{{amount}} ಪಾವತಿ ಪುರಾವೆ ಅಪ್‌ಲೋಡ್ ಮಾಡಿದ್ದಾರೆ.',
    hi: '{{tenant}} ने ₹{{amount}} का भुगतान प्रमाण अपलोड किया।',
    ta: '{{tenant}} ₹{{amount}} கட்டண ஆதாரத்தைப் பதிவேற்றினார்.',
    te: '{{tenant}} ₹{{amount}} చెల్లింపు రుజువును అప్‌లోడ్ చేశారు.',
    ml: '{{tenant}} ₹{{amount}} പണമടവ് തെളിവ് അപ്‌ലോഡ് ചെയ്തു.',
  },
  'payment.verified.pushTitle': {
    en: 'Payment Verified',
    kn: 'ಪಾವತಿ ದೃಢೀಕರಿಸಲಾಗಿದೆ',
    hi: 'भुगतान सत्यापित',
    ta: 'கட்டணம் சரிபார்க்கப்பட்டது',
    te: 'చెల్లింపు ధృవీకరించబడింది',
    ml: 'പണമടവ് സ്ഥിരീകരിച്ചു',
  },
  'payment.verified.body': {
    en: 'Your manual payment of ₹{{amount}} has been verified by the owner.',
    kn: 'ನಿಮ್ಮ ₹{{amount}} ಪಾವತಿಯನ್ನು ಮಾಲೀಕರು ದೃಢೀಕರಿಸಿದ್ದಾರೆ.',
    hi: 'आपके ₹{{amount}} के भुगतान को मालिक ने सत्यापित कर दिया है।',
    ta: 'உங்கள் ₹{{amount}} கட்டணத்தை உரிமையாளர் சரிபார்த்தார்.',
    te: 'మీ ₹{{amount}} చెల్లింపును యజమాని ధృవీకరించారు.',
    ml: 'നിങ്ങളുടെ ₹{{amount}} പണമടവ് ഉടമ സ്ഥിരീകരിച്ചു.',
  },
  'payment.rejected.title': {
    en: 'Payment Rejected',
    kn: 'ಪಾವತಿ ತಿರಸ್ಕರಿಸಲಾಗಿದೆ',
    hi: 'भुगतान अस्वीकृत',
    ta: 'கட்டணம் நிராகரிக்கப்பட்டது',
    te: 'చెల్లింపు తిరస్కరించబడింది',
    ml: 'പണമടവ് നിരസിച്ചു',
  },
  'payment.rejected.body': {
    en: 'Your manual payment of ₹{{amount}} was rejected. Reason: {{reason}}',
    kn: 'ನಿಮ್ಮ ₹{{amount}} ಪಾವತಿಯನ್ನು ತಿರಸ್ಕರಿಸಲಾಗಿದೆ. ಕಾರಣ: {{reason}}',
    hi: 'आपके ₹{{amount}} के भुगतान को अस्वीकार कर दिया गया। कारण: {{reason}}',
    ta: 'உங்கள் ₹{{amount}} கட்டணம் நிராகரிக்கப்பட்டது. காரணம்: {{reason}}',
    te: 'మీ ₹{{amount}} చెల్లింపు తిరస్కరించబడింది. కారణం: {{reason}}',
    ml: 'നിങ്ങളുടെ ₹{{amount}} പണമടവ് നിരസിച്ചു. കാരണം: {{reason}}',
  },
  'charge.waived.title': {
    en: 'Charge Waived',
    kn: 'ಶುಲ್ಕ ಮನ್ನಾ ಮಾಡಲಾಗಿದೆ',
    hi: 'शुल्क माफ किया गया',
    ta: 'கட்டணம் தள்ளுபடி செய்யப்பட்டது',
    te: 'ఛార్జీ మినహాయించబడింది',
    ml: 'ചാർജ് ഒഴിവാക്കി',
  },
  'charge.waived.body': {
    en: '₹{{amount}} of your {{month}} rent has been waived by the owner.',
    kn: 'ನಿಮ್ಮ {{month}} ಬಾಡಿಗೆಯಲ್ಲಿ ₹{{amount}} ಅನ್ನು ಮಾಲೀಕರು ಮನ್ನಾ ಮಾಡಿದ್ದಾರೆ.',
    hi: 'आपके {{month}} के किराए में से ₹{{amount}} मालिक ने माफ कर दिए हैं।',
    ta: 'உங்கள் {{month}} வாடகையில் ₹{{amount}} உரிமையாளரால் தள்ளுபடி செய்யப்பட்டது.',
    te: 'మీ {{month}} అద్దెలో ₹{{amount}} యజమాని మినహాయించారు.',
    ml: 'നിങ്ങളുടെ {{month}} വാടകയിൽ ₹{{amount}} ഉടമ ഒഴിവാക്കി.',
  },
  'tenancy.ended.title': {
    en: 'Tenancy Ended',
    kn: 'ಬಾಡಿಗೆ ಅವಧಿ ಮುಕ್ತಾಯ',
    hi: 'किरायेदारी समाप्त',
    ta: 'குடியிருப்பு முடிந்தது',
    te: 'అద్దె ముగిసింది',
    ml: 'വാടക കാലാവധി അവസാനിച്ചു',
  },
  'tenancy.ended.body': {
    en: 'You have been moved out from your room.',
    kn: 'ನಿಮ್ಮನ್ನು ನಿಮ್ಮ ಕೊಠಡಿಯಿಂದ ಹೊರಗೆ ಕಳುಹಿಸಲಾಗಿದೆ.',
    hi: 'आपको आपके कमरे से मूव-आउट कर दिया गया है।',
    ta: 'நீங்கள் உங்கள் அறையிலிருந்து வெளியேற்றப்பட்டுள்ளீர்கள்.',
    te: 'మిమ్మల్ని మీ గది నుండి మూవ్-అవుట్ చేశారు.',
    ml: 'നിങ്ങളെ മുറിയിൽ നിന്ന് മാറ്റിയിരിക്കുന്നു.',
  },
  'deletion.requested.title': {
    en: 'Tenant Deletion Request',
    kn: 'ಬಾಡಿಗೆದಾರರ ಅಳಿಸುವಿಕೆ ವಿನಂತಿ',
    hi: 'किरायेदार हटाने का अनुरोध',
    ta: 'வாடகைதாரர் நீக்க கோரிக்கை',
    te: 'అద్దెదారు తొలగింపు అభ్యర్థన',
    ml: 'വാടകക്കാരന്റെ ഇല്ലാതാക്കൽ അഭ്യർത്ഥന',
  },
  'deletion.requested.body': {
    en: '{{email}} has requested account deletion.',
    kn: '{{email}} ಖಾತೆ ಅಳಿಸಲು ವಿನಂತಿಸಿದ್ದಾರೆ.',
    hi: '{{email}} ने खाता हटाने का अनुरोध किया है।',
    ta: '{{email}} கணக்கை நீக்கக் கோரியுள்ளார்.',
    te: '{{email}} ఖాతా తొలగింపును అభ్యర్థించారు.',
    ml: '{{email}} അക്കൗണ്ട് ഇല്ലാതാക്കാൻ അഭ്യർത്ഥിച്ചു.',
  },
  'deletion.approved.title': {
    en: 'Deletion Approved',
    kn: 'ಅಳಿಸುವಿಕೆ ಅನುಮೋದಿಸಲಾಗಿದೆ',
    hi: 'हटाने की मंजूरी मिली',
    ta: 'நீக்கம் அங்கீகரிக்கப்பட்டது',
    te: 'తొలగింపు ఆమోదించబడింది',
    ml: 'ഇല്ലാതാക്കൽ അംഗീകരിച്ചു',
  },
  'deletion.approved.body': {
    en: 'Your account deletion has been approved.',
    kn: 'ನಿಮ್ಮ ಖಾತೆ ಅಳಿಸುವಿಕೆಯನ್ನು ಅನುಮೋದಿಸಲಾಗಿದೆ.',
    hi: 'आपके खाता हटाने के अनुरोध को मंजूरी मिल गई है।',
    ta: 'உங்கள் கணக்கு நீக்கம் அங்கீகரிக்கப்பட்டது.',
    te: 'మీ ఖాతా తొలగింపు ఆమోదించబడింది.',
    ml: 'നിങ്ങളുടെ അക്കൗണ്ട് ഇല്ലാതാക്കൽ അംഗീകരിച്ചു.',
  },
  'deletion.rejected.title': {
    en: 'Deletion Request Rejected',
    kn: 'ಅಳಿಸುವಿಕೆ ವಿನಂತಿ ತಿರಸ್ಕರಿಸಲಾಗಿದೆ',
    hi: 'हटाने का अनुरोध अस्वीकृत',
    ta: 'நீக்க கோரிக்கை நிராகரிக்கப்பட்டது',
    te: 'తొలగింపు అభ్యర్థన తిరస్కరించబడింది',
    ml: 'ഇല്ലാതാക്കൽ അഭ്യർത്ഥന നിരസിച്ചു',
  },
  'deletion.rejected.body': {
    en: 'Your deletion request was rejected.',
    kn: 'ನಿಮ್ಮ ಅಳಿಸುವಿಕೆ ವಿನಂತಿಯನ್ನು ತಿರಸ್ಕರಿಸಲಾಗಿದೆ.',
    hi: 'आपका हटाने का अनुरोध अस्वीकार कर दिया गया।',
    ta: 'உங்கள் நீக்க கோரிக்கை நிராகரிக்கப்பட்டது.',
    te: 'మీ తొలగింపు అభ్యర్థన తిరస్కరించబడింది.',
    ml: 'നിങ്ങളുടെ ഇല്ലാതാക്കൽ അഭ്യർത്ഥന നിരസിച്ചു.',
  },
  'deletion.completed.title': {
    en: 'Tenant Account Deleted',
    kn: 'ಬಾಡಿಗೆದಾರರ ಖಾತೆ ಅಳಿಸಲಾಗಿದೆ',
    hi: 'किरायेदार का खाता हटाया गया',
    ta: 'வாடகைதாரர் கணக்கு நீக்கப்பட்டது',
    te: 'అద్దెదారు ఖాతా తొలగించబడింది',
    ml: 'വാടകക്കാരന്റെ അക്കൗണ്ട് ഇല്ലാതാക്കി',
  },
  'deletion.completed.body': {
    en: 'A tenant account has been permanently deleted.',
    kn: 'ಬಾಡಿಗೆದಾರರ ಖಾತೆಯನ್ನು ಶಾಶ್ವತವಾಗಿ ಅಳಿಸಲಾಗಿದೆ.',
    hi: 'एक किरायेदार का खाता स्थायी रूप से हटा दिया गया है।',
    ta: 'ஒரு வாடகைதாரர் கணக்கு நிரந்தரமாக நீக்கப்பட்டது.',
    te: 'ఒక అద్దెదారు ఖాతా శాశ్వతంగా తొలగించబడింది.',
    ml: 'ഒരു വാടകക്കാരന്റെ അക്കൗണ്ട് ശാശ്വതമായി ഇല്ലാതാക്കി.',
  },
  'bill.draftsPending.title': {
    en: 'Bills Not Published Yet',
    kn: 'ಬಿಲ್‌ಗಳನ್ನು ಇನ್ನೂ ಪ್ರಕಟಿಸಿಲ್ಲ',
    hi: 'बिल अभी प्रकाशित नहीं हुए',
    ta: 'பில்கள் இன்னும் வெளியிடப்படவில்லை',
    te: 'బిల్లులు ఇంకా ప్రచురించబడలేదు',
    ml: 'ബില്ലുകൾ ഇതുവരെ പ്രസിദ്ധീകരിച്ചില്ല',
  },
  'bill.draftsPending.body': {
    en: '{{count}} draft bill(s) are still unpublished (oldest: {{month}}). Tenants cannot see or pay them until you publish.',
    kn: '{{count}} ಕರಡು ಬಿಲ್(ಗಳು) ಇನ್ನೂ ಪ್ರಕಟಿಸಲಾಗಿಲ್ಲ (ಹಳೆಯದು: {{month}}). ನೀವು ಪ್ರಕಟಿಸುವವರೆಗೆ ಬಾಡಿಗೆದಾರರು ನೋಡಲು ಅಥವಾ ಪಾವತಿಸಲು ಸಾಧ್ಯವಿಲ್ಲ.',
    hi: '{{count}} ड्राफ्ट बिल अभी भी अप्रकाशित हैं (सबसे पुराना: {{month}})। आपके प्रकाशित करने तक किरायेदार उन्हें देख या भुगतान नहीं कर सकते।',
    ta: '{{count}} வரைவு பில்(கள்) இன்னும் வெளியிடப்படவில்லை (பழையது: {{month}}). நீங்கள் வெளியிடும் வரை வாடகைதாரர்கள் பார்க்கவோ செலுத்தவோ முடியாது.',
    te: '{{count}} డ్రాఫ్ట్ బిల్లు(లు) ఇంకా ప్రచురించబడలేదు (పాతది: {{month}}). మీరు ప్రచురించే వరకు అద్దెదారులు చూడలేరు లేదా చెల్లించలేరు.',
    ml: '{{count}} ഡ്രാഫ്റ്റ് ബിൽ(കൾ) ഇതുവരെ പ്രസിദ്ധീകരിച്ചിട്ടില്ല (ഏറ്റവും പഴയത്: {{month}}). നിങ്ങൾ പ്രസിദ്ധീകരിക്കുന്നതുവരെ വാടകക്കാർക്ക് കാണാനോ അടയ്ക്കാനോ കഴിയില്ല.',
  },

  'withdrawal.rejected.title': {
    en: 'Withdrawal Request Rejected',
    kn: 'ಹಿಂಪಡೆಯುವ ವಿನಂತಿ ತಿರಸ್ಕರಿಸಲಾಗಿದೆ',
    hi: 'निकासी अनुरोध अस्वीकृत',
    ta: 'பணம் எடுக்கும் கோரிக்கை நிராகரிக்கப்பட்டது',
    te: 'విత్‌డ్రాయల్ అభ్యర్థన తిరస్కరించబడింది',
    ml: 'പിൻവലിക്കൽ അഭ്യർത്ഥന നിരസിച്ചു',
  },
  'withdrawal.rejected.body': {
    en: 'Your withdrawal request of ₹{{amount}} has been rejected and the amount refunded to your wallet. Reason: {{reason}}',
    kn: 'ನಿಮ್ಮ ₹{{amount}} ಹಿಂಪಡೆಯುವ ವಿನಂತಿಯನ್ನು ತಿರಸ್ಕರಿಸಲಾಗಿದೆ ಮತ್ತು ಮೊತ್ತವನ್ನು ನಿಮ್ಮ ವಾಲೆಟ್‌ಗೆ ಮರುಪಾವತಿಸಲಾಗಿದೆ. ಕಾರಣ: {{reason}}',
    hi: 'आपका ₹{{amount}} का निकासी अनुरोध अस्वीकार कर दिया गया और राशि आपके वॉलेट में वापस कर दी गई। कारण: {{reason}}',
    ta: 'உங்கள் ₹{{amount}} பணம் எடுக்கும் கோரிக்கை நிராகரிக்கப்பட்டு தொகை உங்கள் வாலெட்டில் திருப்பியளிக்கப்பட்டது. காரணம்: {{reason}}',
    te: 'మీ ₹{{amount}} విత్‌డ్రాయల్ అభ్యర్థన తిరస్కరించబడింది మరియు మొత్తం మీ వాలెట్‌కు తిరిగి జమ చేయబడింది. కారణం: {{reason}}',
    ml: 'നിങ്ങളുടെ ₹{{amount}} പിൻവലിക്കൽ അഭ്യർത്ഥന നിരസിക്കുകയും തുക വാലറ്റിലേക്ക് തിരികെ നൽകുകയും ചെയ്തു. കാരണം: {{reason}}',
  },
  'withdrawal.settled.title': {
    en: 'Withdrawal Completed',
    kn: 'ಹಿಂಪಡೆಯುವಿಕೆ ಪೂರ್ಣಗೊಂಡಿದೆ',
    hi: 'निकासी पूरी हुई',
    ta: 'பணம் எடுப்பு நிறைவடைந்தது',
    te: 'విత్‌డ్రాయల్ పూర్తయింది',
    ml: 'പിൻവലിക്കൽ പൂർത്തിയായി',
  },
  'withdrawal.settled.body': {
    en: 'Your withdrawal of ₹{{amount}} has been completed. UTR: {{utr}}',
    kn: 'ನಿಮ್ಮ ₹{{amount}} ಹಿಂಪಡೆಯುವಿಕೆ ಪೂರ್ಣಗೊಂಡಿದೆ. UTR: {{utr}}',
    hi: 'आपकी ₹{{amount}} की निकासी पूरी हो गई है। UTR: {{utr}}',
    ta: 'உங்கள் ₹{{amount}} பணம் எடுப்பு நிறைவடைந்தது. UTR: {{utr}}',
    te: 'మీ ₹{{amount}} విత్‌డ్రాయల్ పూర్తయింది. UTR: {{utr}}',
    ml: 'നിങ്ങളുടെ ₹{{amount}} പിൻവലിക്കൽ പൂർത്തിയായി. UTR: {{utr}}',
  },

  'credit.unapplied.title': {
    en: 'Unrefunded Rent Credit',
    kn: 'ಮರುಪಾವತಿಯಾಗದ ಬಾಡಿಗೆ ಕ್ರೆಡಿಟ್',
    hi: 'बिना लौटाया किराया क्रेडिट',
    ta: 'திருப்பித் தராத வாடகை கிரெடிட்',
    te: 'తిరిగి ఇవ్వని అద్దె క్రెడిట్',
    ml: 'തിരികെ നൽകാത്ത വാടക ക്രെഡിറ്റ്',
  },
  'credit.unapplied.body': {
    en: '{{count}} moved-out tenant(s) have ₹{{amount}} of overpaid rent credit that has not been refunded or adjusted. Settle it with their deposit refund.',
    kn: '{{count}} ಖಾಲಿ ಮಾಡಿದ ಬಾಡಿಗೆದಾರರ ₹{{amount}} ಹೆಚ್ಚುವರಿ ಬಾಡಿಗೆ ಕ್ರೆಡಿಟ್ ಇನ್ನೂ ಮರುಪಾವತಿಯಾಗಿಲ್ಲ ಅಥವಾ ಹೊಂದಾಣಿಕೆಯಾಗಿಲ್ಲ. ಠೇವಣಿ ಮರುಪಾವತಿಯೊಂದಿಗೆ ಇತ್ಯರ್ಥಗೊಳಿಸಿ.',
    hi: '{{count}} मूव-आउट किरायेदारों का ₹{{amount}} का अधिक भुगतान किया किराया क्रेडिट अभी तक लौटाया या समायोजित नहीं हुआ है। इसे उनकी जमा राशि की वापसी के साथ निपटाएँ।',
    ta: '{{count}} வெளியேறிய வாடகைதாரர்களின் ₹{{amount}} கூடுதல் வாடகை கிரெடிட் இன்னும் திருப்பித் தரப்படவில்லை அல்லது சரிசெய்யப்படவில்லை. டெபாசிட் திருப்பிச் செலுத்துதலுடன் தீர்த்து வையுங்கள்.',
    te: '{{count}} ఖాళీ చేసిన అద్దెదారుల ₹{{amount}} అదనపు అద్దె క్రెడిట్ ఇంకా తిరిగి ఇవ్వలేదు లేదా సర్దుబాటు చేయలేదు. డిపాజిట్ వాపసుతో పాటు పరిష్కరించండి.',
    ml: '{{count}} ഒഴിഞ്ഞ വാടകക്കാരുടെ ₹{{amount}} അധിക വാടക ക്രെഡിറ്റ് ഇതുവരെ തിരികെ നൽകുകയോ ക്രമീകരിക്കുകയോ ചെയ്തിട്ടില്ല. ഡെപ്പോസിറ്റ് റീഫണ്ടിനൊപ്പം തീർപ്പാക്കുക.',
  },

  /* ── misc / generic ───────────────────────────────────────────── */
  'notification.generic.body': {
    en: 'You have a new notification.',
    kn: 'ನಿಮಗೆ ಹೊಸ ಅಧಿಸೂಚನೆ ಇದೆ.',
    hi: 'आपके पास एक नई सूचना है।',
    ta: 'உங்களுக்கு ஒரு புதிய அறிவிப்பு உள்ளது.',
    te: 'మీకు కొత్త నోటిఫికేషన్ ఉంది.',
    ml: 'നിങ്ങൾക്ക് ഒരു പുതിയ അറിയിപ്പ് ഉണ്ട്.',
  },
  'billing.completed': {
    en: 'Billing cycle for {{month}} completed: {{count}} bills generated.',
    kn: '{{month}} ಬಿಲ್ಲಿಂಗ್ ಸೈಕಲ್ ಪೂರ್ಣಗೊಂಡಿದೆ: {{count}} ಬಿಲ್ಗಳನ್ನು ರಚಿಸಲಾಗಿದೆ.',
    hi: '{{month}} की बिलिंग साइकिल पूरी हुई: {{count}} बिल बनाए गए।',
    ta: '{{month}} பில்லிங் சுழற்சி முடிந்தது: {{count}} பில்கள் உருவாக்கப்பட்டன.',
    te: '{{month}} బిల్లింగ్ చక్రం పూర్తయింది: {{count}} బిల్లులు రూపొందించబడ్డాయి.',
    ml: '{{month}} ബില്ലിംഗ് സൈക്കിൾ പൂർത്തിയായി: {{count}} ബില്ലുകൾ സൃഷ്ടിച്ചു.',
  },

  /* ── drafts / WhatsApp ─────────────────────────────────────────── */
  'whatsapp.reminder': {
    en: 'Dear {{name}} (Room {{room}}), your rent for {{month}} of Rs.{{amount}} is still pending. Kindly pay at the earliest. - Happy Renting',
    kn: 'ಪ್ರಿಯ {{name}} (ಕೊಠಡಿ {{room}}), ನಿಮ್ಮ {{month}} ತಿಂಗಳ ಬಾಡಿಗೆ ₹{{amount}} ಇನ್ನೂ ಬಾಕಿ ಇದೆ. ದಯವಿಟ್ಟು ಸಾಧ್ಯವಾದಷ್ಟು ಬೇಗ ಪಾವತಿಸಿ. - ಹ್ಯಾಪಿ ರೆಂಟಿಂಗ್',
    hi: 'प्रिय {{name}} (कमरा {{room}}), आपका {{month}} का ₹{{amount}} किराया अभी भी बकाया है। कृपया जल्द से जल्द भुगतान करें। - हैपी रेंटिंग',
    ta: 'அன்புள்ள {{name}} (அறை {{room}}), உங்கள் {{month}} மாத வாடகை ₹{{amount}} இன்னும் நிலுவையில் உள்ளது. தயவுசெய்து விரைவில் செலுத்தவும். - Happy Renting',
    te: 'ప్రియమైన {{name}} (గది {{room}}), మీ {{month}} నెల అద్దె ₹{{amount}} ఇంకా బాకీ ఉంది. దయచేసి వీలైనంత త్వరగా చెల్లించండి. - హ్యాపీ రెంటింగ్',
    ml: 'ബഹുമാനപ്പെട്ട {{name}} (മുറി {{room}}), നിങ്ങളുടെ {{month}} മാസത്തെ ₹{{amount}} വാടക ഇനിയും ബാക്കിയുണ്ട്. ദയവായി ഉടൻ നൽകുക. - ഹാപ്പി റെന്റിംഗ്',
  },

  /* ── months (used in WhatsApp/reminders, human friendly) ─────────── */
  'monthJan': { en: 'January', kn: 'ಜನವರಿ', hi: 'जनवरी', ta: 'ஜனவரி', te: 'జనవరి', ml: 'ജനുവരി' },
  'monthFeb': { en: 'February', kn: 'ಫೆಬ್ರವರಿ', hi: 'फ़रवरी', ta: 'பிப்ரவரி', te: 'ఫిబ్రవరి', ml: 'ഫെബ്രുവരി' },
  'monthMar': { en: 'March', kn: 'ಮಾರ್ಚ್', hi: 'मार्च', ta: 'மார்ச்', te: 'మార్చి', ml: 'മാർച്ച്' },
  'monthApr': { en: 'April', kn: 'ಏಪ್ರಿಲ್', hi: 'अप्रैल', ta: 'ஏப்ரல்', te: 'ఏప్రిల్', ml: 'ഏപ്രിൽ' },
  'monthMay': { en: 'May', kn: 'ಮೇ', hi: 'मई', ta: 'மே', te: 'మే', ml: 'മേയ്' },
  'monthJun': { en: 'June', kn: 'ಜೂನ್', hi: 'जून', ta: 'ஜூன்', te: 'జూన్', ml: 'ജൂൺ' },
  'monthJul': { en: 'July', kn: 'ಜುಲೈ', hi: 'जुलाई', ta: 'ஜூலை', te: 'జూలై', ml: 'ജൂലൈ' },
  'monthAug': { en: 'August', kn: 'ಆಗಸ್ಟ್', hi: 'अगस्त', ta: 'ஆகஸ்ட்', te: 'ఆగస్టు', ml: 'ഓഗസ്റ്റ്' },
  'monthSep': { en: 'September', kn: 'ಸೆಪ್ಟೆಂಬರ್', hi: 'सितंबर', ta: 'செப்டம்பர்', te: 'సెప్టెంబర్', ml: 'സെപ്റ്റംബർ' },
  'monthOct': { en: 'October', kn: 'ಅಕ್ಟೋಬರ್', hi: 'अक्टूबर', ta: 'அக்டோபர்', te: 'అక్టోబర్', ml: 'ഒക്ടോബർ' },
  'monthNov': { en: 'November', kn: 'ನವೆಂಬರ್', hi: 'नवंबर', ta: 'நவம்பர்', te: 'నవంబర్', ml: 'നവംബർ' },
  'monthDec': { en: 'December', kn: 'ಡಿಸೆಂಬರ್', hi: 'दिसंबर', ta: 'டிசம்பர்', te: 'డిసెంబర్', ml: 'ഡിസംബർ' },
};

/** Resolve a translated string with {{placeholder}} variable interpolation. */
function t(key, vars, language) {
  const lang = normalizeLanguage(language);
  const entry = DICTIONARY[key];
  let str = entry ? (entry[lang] || entry.en || key) : key;
  if (!vars) return str;
  return str.replace(/\{\{(\w+)\}\}/g, (m, name) => {
    return vars[name] !== undefined ? String(vars[name]) : m;
  });
}

/** Normalize a raw user language value to a supported code, falling back to en. */
function normalizeLanguage(language) {
  if (!language) return 'en';
  const code = String(language).toLowerCase().split('-')[0].split('_')[0];
  return SUPPORTED_LANGUAGES.includes(code) ? code : 'en';
}

/** Helper: translate a month key (e.g. '2026-08') to the user's language. */
function translateMonth(monthKey, language) {
  if (!monthKey) return monthKey || '';
  const match = String(monthKey).match(/^(\d{4})-(\d{2})$/);
  if (!match) return String(monthKey);
  const [, year, m] = match;
  const key = 'month' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
  return `${t(key, null, language)} ${year}`;
}

module.exports = {
  SUPPORTED_LANGUAGES,
  t,
  normalizeLanguage,
  translateMonth,
  DICTIONARY,
};
