// Sweet words under every photo — written for Alaa, in a warm romantic
// tone that fits the calm Cinderella love theme. Shared by the visitor
// app (main.js) and the admin page (admin.js).
// When a photo is added, one is picked automatically and stored in the
// photo doc's `caption` field — the uploader types nothing. Photos added
// before captions existed have no stored caption, so the gallery falls
// back to a deterministic pick by position (index % list length), which
// means EVERY photo always shows a sweet word under it.

export const SWEET_CAPTIONS = [
  'أنتِ أجمل حاجة في يومي ♡',
  'ضحكتك بتنوّر كل حاجة',
  'وجودك بيخلّي الدنيا أهدى',
  'أنتِ سندريلا حياتي',
  'كل صورة ليكي حكاية حلوة',
  'يا قمر أيامي ولياليها',
  'بحبك أكتر من الكلام',
  'أنتِ الهدوء اللي بدوّر عليه',
  'عيونك فيها كل الحكاية',
  'معاكِ الدنيا ليها طعم تاني',
  'أنتِ فرحتي اللي مبتخلصش',
  'يا أحلى صدفة في عمري',
  'قلبك أنضف قلب عرفته',
  'كل يوم معاكِ أجمل من اللي قبله',
  'أنتِ دنيتي كلها',
  'صورتك دي بتخلّي يومي أحلى',
  'يا وردة أيامي',
  'حبك ساكن في قلبي',
  'أنتِ النجمة اللي بتنوّر سمايا',
  'معاكِ بحس إني في بيتي',
  'أنتِ الحنية كلها',
  'يا أجمل قدر ربنا كتبهولي',
  'ضحكتك أحلى من كل حاجة',
  'أنتِ البداية الحلوة لكل يوم',
];

// Random pick for a newly added photo.
export function randomCaption() {
  return SWEET_CAPTIONS[Math.floor(Math.random() * SWEET_CAPTIONS.length)];
}

// Deterministic fallback for photos without a stored caption — same
// position in the (newest-first) gallery always shows the same word.
export function captionForIndex(i) {
  return SWEET_CAPTIONS[((i % SWEET_CAPTIONS.length) + SWEET_CAPTIONS.length) % SWEET_CAPTIONS.length];
}
