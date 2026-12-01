import { t as bippoT, ticketLink } from './i18n.js';
import React, { useState, useEffect } from 'react';
import { LogOut, Save } from 'lucide-react';
import { cloud, db } from './store';
import { getSettings, saveSettings } from './shopSettings';
import { shopActivity } from './shopActivities';
import { rememberBranch } from './merchantBranches';
import { parseSlots } from './clinicRules';
import MerchantAlertSettings from './MerchantAlertSettings';
import './shop-settings.css';
export default function ShopSettings({ onSaved, branchOnly = false }) {
  // Reserved numbers typed so far (the home quota is their count).
  const slotsOf = (form) => parseSlots(form?.slots_text ?? (form?.reserved_slots || []).join(','));
  const [form, setForm] = useState(null),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [email, setEmail] = useState(''),
    [everywhere, setEverywhere] = useState(false);
  useEffect(() => {
    let alive = true;
    getSettings()
      .then((value) => {
        if (!alive) return;
        setForm(value);
      })
      .catch((e) => alive && setError(e.message));
    if (!branchOnly)
      db?.auth.getUser().then(({ data }) => alive && setEmail(data.user?.email || ''));
    return () => {
      alive = false;
    };
  }, [branchOnly]);
  const update = (field, value) => {
    setForm((v) => ({
      ...v,
      [field]: value,
    }));
    setMessage('');
  };
  return (
    <section className="panel shop-settings">
      <h2>{bippoT('إعدادات المحل')}</h2>
      <p>{bippoT('عرّف بمحلك. الاسم والشعار يبانوا للزبون في صفحة الطلب.')}</p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!form ? (
        <p>{bippoT('نحمّلو الإعدادات…')}</p>
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError('');
            setMessage('');
            try {
              const saved = await saveSettings(form);
              setForm(saved);
              onSaved?.(saved);
              setMessage(bippoT('تسجّلت إعدادات المحل.'));
            } catch (e) {
              setError(e.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <section className="shop-review-section">
            <p>
              {bippoT('نوع النشاط')} · <strong>{shopActivity(form.kind).label}</strong>
            </p>
            {form.waiting_mode && (
              <p>
                {bippoT('طريقة الانتظار')} ·{' '}
                <strong>
                  {bippoT(form.waiting_mode === 'return' ? 'يروح ويرجع' : 'يستنّى عندي')}
                </strong>
              </p>
            )}
            {form.kind === 'clinic' ? (
              <>
                <p>{bippoT('QR ثابت للاستقبال يعطي للمريض رقم دور.')}</p>
                <label>
                  {bippoT('القاعات أو الأطباء')}
                  <input
                    disabled={busy}
                    maxLength={330}
                    placeholder={bippoT('مثلًا القاعة 1، د. سعاد')}
                    value={form.rooms_text ?? (form.clinic_rooms || []).join('، ')}
                    onChange={(e) => update('rooms_text', e.target.value)}
                  />
                </label>
                <p>
                  {bippoT(
                    'افصل بينهم بفاصلة، حتى 10. يبان زرّ «نادِ التالي» لكل واحد، والمريض يشوف وين يروح. خليه فاضي إذا عندك طبيب واحد.',
                  )}
                </p>
                <fieldset className="clinic-remote-settings">
                  <legend>{bippoT('الحجز من الدار')}</legend>
                  <label>
                    {bippoT('أماكن محجوزة في الطابور (اختياري)')}
                    <input
                      disabled={busy}
                      maxLength={150}
                      dir="ltr"
                      inputMode="numeric"
                      placeholder={bippoT('مثلًا 3، 6، 9، 12، 15')}
                      value={form.slots_text ?? (form.reserved_slots || []).join(', ')}
                      onChange={(e) => update('slots_text', e.target.value)}
                    />
                  </label>
                  <p>
                    {bippoT(
                      'للعيادة اللي مازالت تعطي أرقام في الورق: اللي يحجز من الدار ياخذ واحد من هاد الأرقام، وفي الورق تخطاهم. الحصة تولّي عددهم.',
                    )}
                  </p>
                  <label>
                    {bippoT('أرقام الحجز من الدار في اليوم')}
                    <input
                      type="number"
                      min={0}
                      max={200}
                      inputMode="numeric"
                      disabled={busy || slotsOf(form).length > 0}
                      value={slotsOf(form).length || (form.remote_quota ?? 0)}
                      onChange={(e) => update('remote_quota', e.target.value)}
                    />
                  </label>
                  <label>
                    {bippoT('يبدا الحجز من الدار على الساعة')}
                    <select
                      disabled={busy || !(Number(form.remote_quota) || slotsOf(form).length)}
                      value={form.remote_opens_hour ?? 7}
                      onChange={(e) => update('remote_opens_hour', e.target.value)}
                    >
                      {Array.from({ length: 24 }, (_, hour) => (
                        <option key={hour} value={hour}>
                          {String(hour).padStart(2, '0')}:00
                        </option>
                      ))}
                    </select>
                  </label>
                  <p>
                    {bippoT(
                      '0 = مطفي. كي تفعّلو، الرابط اللي تحت يعطي غير هاد العدد من الأرقام كل يوم، وكل تليفون رقم واحد. الباقي للي يجيو للعيادة ويسكانيو الكود تاع الاستقبال: اطبعو من جديد من «الفروع والأكواد».',
                    )}
                  </p>
                  {(Number(form.remote_quota) > 0 || slotsOf(form).length > 0) && form.shop_id && (
                    <p className="clinic-remote-link">
                      {bippoT('رابط الحجز من الدار (فيسبوك، واتساب):')}
                      <code dir="ltr">{ticketLink('queue/' + form.shop_id)}</code>
                    </p>
                  )}
                </fieldset>
              </>
            ) : (
              <>
                <label>
                  {bippoT('طريقة متابعة الطلب')}
                  <select
                    disabled={busy}
                    value={form.tracking_mode}
                    onChange={(e) => update('tracking_mode', e.target.value)}
                  >
                    <option value="order">{bippoT('QR لكل طلب (افتراضي)')}</option>
                    <option value="counter">{bippoT('QR ثابت عند الكونتوار')}</option>
                    <option value="invoice">{bippoT('QR ثابت + رقم الفاتورة')}</option>
                  </select>
                </label>
                <p>
                  {form.tracking_mode === 'invoice'
                    ? bippoT(
                        'حمّل QR من الفروع والأكواد وحطّه في قالب الفاتورة. الزبون يسجّل رقم الطلب وحده.',
                      )
                    : form.tracking_mode === 'counter'
                      ? bippoT(
                          'اطبع الملصق مرة وحدة. سجّل طلب واحد، خليه يمسح QR، ومن بعد زيد الطلب التالي.',
                        )
                      : bippoT('الزبون يمسح QR من تيكي الطلب ويفتح طلبه مباشرة.')}
                </p>
              </>
            )}
          </section>
          <div className="shop-settings-grid">
            <label>
              {bippoT('اسم المحل')}
              <input
                required
                maxLength={100}
                value={form.name}
                onChange={(e) => update('name', e.target.value)}
              />
            </label>
            <label>
              {bippoT('المدينة')}
              <input
                maxLength={100}
                value={form.city}
                onChange={(e) => update('city', e.target.value)}
              />
            </label>
          </div>
          <label>
            {bippoT('عنوان المحل')}
            <input
              maxLength={200}
              value={form.address}
              onChange={(e) => update('address', e.target.value)}
            />
          </label>
          <MerchantAlertSettings form={form} update={update} busy={busy} />
          <button className="button" disabled={busy}>
            <Save size={18} /> {busy ? bippoT('نحفظو…') : bippoT('حفظ الإعدادات')}
          </button>
          {message && (
            <p role="status" className="notice">
              {message}
            </p>
          )}
        </form>
      )}
      {!branchOnly && (
        <div className="shop-account">
          <h3>{bippoT('الحساب')}</h3>
          {email && <p dir="ltr">{email}</p>}
          {cloud && (
            <a className="button outline" href="/account">
              {bippoT('تغيير كلمة المرور')}
            </a>
          )}
          <button
            className="button logout-button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError('');
              try {
                if (cloud) {
                  const { error } = await db.auth.signOut();
                  if (error) throw error;
                  rememberBranch(null);
                } else location.assign('/');
              } catch (e) {
                setError(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <LogOut size={18} />
            {bippoT(' تسجيل الخروج')}
          </button>
          {cloud && (
            <>
              <button
                type="button"
                className="button outline logout-everywhere"
                disabled={busy}
                onClick={async () => {
                  if (!everywhere) return setEverywhere(true);
                  setBusy(true);
                  setError('');
                  try {
                    const { error } = await db.auth.signOut({ scope: 'global' });
                    if (error) throw error;
                    rememberBranch(null);
                  } catch (e) {
                    setError(e.message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <LogOut size={18} />
                {everywhere ? bippoT('أكّد: اخرج من كل الأجهزة') : bippoT('اخرج من كل الأجهزة')}
              </button>
              <small className="logout-everywhere-note">
                {bippoT(
                  'إذا شكّيت بلي واحد آخر داخل بحسابك. كل جهاز يطلب كود جديد، والأجهزة المفتوحة تخرج في أقل من ساعة.',
                )}
              </small>
            </>
          )}
        </div>
      )}
    </section>
  );
}
