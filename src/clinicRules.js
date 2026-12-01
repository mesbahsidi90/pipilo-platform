// Phone typed at reception: null when empty, false when invalid, else digits (+ allowed).
export function cleanPhone(raw) {
  const value = String(raw || '').replace(/[\s().-]/g, '');
  if (!value) return null;
  return /^\+?[0-9]{6,15}$/.test(value) ? value : false;
}

// WhatsApp link; local Algerian numbers (0XXXXXXXXX) get the 213 prefix.
export function whatsappLink(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  if (/^0[5-7][0-9]{8}$/.test(digits)) digits = '213' + digits.slice(1);
  return 'https://wa.me/' + digits;
}

// Whole minutes a patient has been waiting since joining (or rejoining) the line.
export function waitedMinutes(order, now = Date.now()) {
  const since = Date.parse(order.restored_at || order.created_at);
  return Number.isFinite(since) ? Math.max(0, Math.floor((now - since) / 60000)) : 0;
}

// Line order: priority patients first, then time in line (or the number, when
// the clinic keeps reserved numbers), then id (same as the server).
export function queueCompare(a, b, byNumber = false) {
  const since = (row) => row.restored_at || row.created_at;
  return (
    Number(Boolean(b.priority)) - Number(Boolean(a.priority)) ||
    (byNumber ? Number(a.number) - Number(b.number) : 0) ||
    since(a).localeCompare(since(b)) ||
    a.id.localeCompare(b.id)
  );
}
// Reserved numbers for home bookings: «3، 6، 9» → [3, 6, 9] (1–500, up to 30).
export function parseSlots(raw) {
  const values = String(raw || '')
    .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
    .split(/[^0-9]+/)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 500);
  return [...new Set(values)].sort((a, b) => a - b).slice(0, 30);
}

// Rooms or doctors typed at reception: «القاعة 1، د. سعاد» → ['القاعة 1', 'د. سعاد'].
export function parseRooms(raw) {
  const rooms = [];
  for (const part of String(raw || '').split(/[,،\n]/)) {
    const room = part.replace(/\s+/g, ' ').trim().slice(0, 30);
    if (room && !rooms.includes(room)) rooms.push(room);
  }
  return rooms.slice(0, 10);
}

// «قرب دورك»: true once, when the patient moves from more than two ahead to two or fewer.
export const nearLimit = 2;
export function becameNear(previous, ahead) {
  return (
    typeof previous === 'number' &&
    typeof ahead === 'number' &&
    previous > nearLimit &&
    ahead <= nearLimit
  );
}

// Today's date in Algeria, as the server stores «وقّف الأرقام».
export function algiersToday(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Algiers' }).format(now);
}
export const queuePaused = (pausedOn, now = Date.now()) =>
  Boolean(pausedOn) && pausedOn === algiersToday(now);

// «الطبيب وصل / بدا الفحص»: away | arrived | started, for today only.
export const doctorStates = ['away', 'arrived', 'started'];
const demoDoctorKey = 'bipilo-demo-doctor';
export function readDemoDoctor(now = Date.now()) {
  try {
    const value = JSON.parse(localStorage.getItem(demoDoctorKey) || 'null');
    return value && value.on === algiersToday(now) && doctorStates.includes(value.status)
      ? { status: value.status, at: value.at }
      : null;
  } catch {
    return null;
  }
}
export function writeDemoDoctor(status, now = Date.now()) {
  try {
    if (!status) localStorage.removeItem(demoDoctorKey);
    else
      localStorage.setItem(
        demoDoctorKey,
        JSON.stringify({ status, on: algiersToday(now), at: new Date(now).toISOString() }),
      );
  } catch {
    // Demo only.
  }
  return readDemoDoctor(now);
}
// «09:40» in Algeria.
export const algiersTime = (at) =>
  at
    ? new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Algiers',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(at))
    : '';
