import { t as bippoT, locale as bippoLocale, ticketLink } from './i18n.js';
import React, { useState, useEffect, useRef } from 'react';
import {
  Plus,
  Gift,
  LayoutGrid,
  Volume2,
  VolumeX,
  Hash,
  Settings,
  Clock,
  Check,
  CheckCheck,
  ScanLine,
  BarChart3,
  List,
  QrCode,
  Palette,
  MessageCircle,
  ChefHat,
  Sparkles,
  CreditCard,
  Users,
  LogOut,
  BellRing,
  Megaphone,
  RotateCcw,
  X,
  Phone,
  UserX,
  CirclePause,
  CirclePlay,
  Star,
  Ellipsis,
} from 'lucide-react';
import {
  cloud,
  db,
  listOrders,
  createOrder,
  transition,
  recallOrder,
  subscribe,
  counterScanRequired,
  sandbox,
} from './store';
import { active, statuses } from './domain';
import DotNumber from './DotNumber';
import Reports from './Reports';
import ShopSettings from './ShopSettings.jsx';
import CustomerDesigner from './CustomerDesigner';
import { getSettings } from './shopSettings';
import { shopActivity } from './shopActivities';
import { duration, secondsBetween } from './reporting';
import Brand from './Brand';
import { QRCodeSVG } from 'qrcode.react';
import { counterRoute } from './counterAccess';
import { ringTrialOrder, trialAvailable, trialPlaceId } from './trialSync';
import { supportPhone, supportWhatsApp } from './contactDetails';
import MerchantCodes from './MerchantCodes';
import MerchantSubscription from './MerchantSubscription';
import MerchantFeedback from './MerchantFeedback';
import MerchantAssistant from './MerchantAssistant';
import MerchantTeam, { BranchSelector, workspaceAction } from './MerchantTeam';
import { rememberBranch } from './merchantBranches';
import './merchant-workspace.css';
import {
  addPatient,
  clinicAction,
  demoQueuePausedOn,
  doctorInfo,
  setDoctorStatus,
  setPriority,
  setQueuePaused,
} from './ClinicQueue';
import { cleanPhone, queueCompare, queuePaused, waitedMinutes, whatsappLink } from './clinicRules';
import { usePanelTitle } from './pageTitle';
import { retryPush } from './OrderAlerts';
import { staffSignals } from './guestApi';
import GuestStatus from './GuestStatus';
import { staffCues } from './staffCues';
import { nextOrderNumber } from './orderNumbers';
import { createOrderAudio } from './orderAudio';
import { toneSource } from './alertTones';
import { branchLoyalty, redeemLoyalty } from './loyalty';
import MerchantFeatures from './MerchantFeatures';
import QuickCall from './QuickCall';
import { callAction, calledOrders, waitingOrders } from './quickCallRules';
import { ShopAnnouncements } from './PlatformAnnouncements';
import OnlineOrderInfo from './OnlineOrderInfo';
import { acceptOnlineOrder } from './ordering';
import './loyalty-card.css';
import './guest-experience.css';
export default function Orders({ Share, workspace }) {
  const [orders, setOrders] = useState(null),
    [error, setError] = useState(''),
    [number, setNumber] = useState(''),
    [guestName, setGuestName] = useState(''),
    [patient, setPatient] = useState({ name: '', phone: '' }),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState(null),
    [tab, setTab] = useState(
      ['kitchen', 'codes', 'customer-screen'].includes(workspace) ? workspace : 'orders',
    ),
    [assistantReportPeriod, setAssistantReportPeriod] = useState(null),
    [screenOrderId, setScreenOrderId] = useState(''),
    [addingBranch, setAddingBranch] = useState(false),
    [signalsUnavailable, setSignalsUnavailable] = useState(false),
    [shop, setShop] = useState(null),
    [shopError, setShopError] = useState(''),
    [paidPlan, setPaidPlan] = useState(null),
    [workspaceData, setWorkspaceData] = useState(null),
    [workspaceError, setWorkspaceError] = useState(''),
    [staffSound, setStaffSound] = useState(false),
    [pausedOn, setPausedOn] = useState(null);
  const cueState = useRef(null);
  const cueAudio = useRef(null);

  async function refreshWorkspace() {
    if (!cloud) return;
    try {
      setWorkspaceData(await workspaceAction('list'));
      setWorkspaceError('');
    } catch {
      setWorkspaceError(bippoT('تعذر تحميل الفروع والفريق.'));
    }
  }

  useEffect(() => {
    void refreshWorkspace();
  }, []);
  useEffect(() => {
    if (!cloud || !shop?.shop_id) return;
    let active = true;
    // The plan this branch runs on now: its features, and the grace end date.
    db.rpc('current_branch_plan').then(({ data, error }) => {
      if (active && !error && data)
        setPaidPlan({
          branch: shop.shop_id,
          enabled: Boolean(data.paid),
          features: data.features || [],
          grace: data.grace_until || null,
        });
    });
    return () => {
      active = false;
    };
  }, [shop?.shop_id]);
  const activity = shopActivity(shop?.kind);
  useEffect(() => {
    // A settings save returns only the edited fields: keep the pause we know.
    if (!shop) return;
    if (!cloud) setPausedOn(demoQueuePausedOn());
    else if ('queue_paused_on' in shop) setPausedOn(shop.queue_paused_on || null);
  }, [shop]);
  // «الطبيب وصل / بدا الفحص»: today's status, shown to waiting patients.
  const [doctor, setDoctor] = useState(null);
  useEffect(() => {
    if (!activity.clinic || !shop) return;
    let alive = true;
    doctorInfo(shop.shop_id)
      .then((value) => alive && setDoctor(value))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [activity.clinic, shop?.shop_id]);
  const rooms = activity.clinic && Array.isArray(shop?.clinic_rooms) ? shop.clinic_rooms : [];
  // Reserved numbers for home bookings: the line then goes by number.
  const slots = activity.clinic && Array.isArray(shop?.reserved_slots) ? shop.reserved_slots : [];
  const paused = activity.clinic && queuePaused(pausedOn);
  // Laundries, car washes, tailors…: a service is «worked on», not «prepared».
  const service = !activity.clinic && !activity.foodService;
  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const rows = await listOrders();
        let signals = {};
        let unavailable = false;
        try {
          signals = await staffSignals(rows.map((o) => o.id));
        } catch {
          unavailable = true;
        }
        let cards = {};
        try {
          cards = await branchLoyalty(rows.filter(active).map((o) => o.id));
        } catch {
          // The stamp card is an extra: orders still load without it.
        }
        if (alive) {
          setOrders(
            rows.map((o) => ({
              ...o,
              guest: signals[o.id] || null,
              loyalty: cards[o.id] || null,
            })),
          );
          setSignalsUnavailable(unavailable);
          setError('');
        }
      } catch (e) {
        if (alive) setError(e.message);
      }
    }
    load();
    const stop = subscribe(load);
    return () => {
      alive = false;
      stop();
    };
  }, []);
  useEffect(() => {
    let alive = true;
    setShopError('');
    getSettings()
      .then((value) => {
        if (alive) setShop(value);
      })
      .catch((e) => {
        if (alive) setShopError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [tab]);

  useEffect(() => {
    if (!orders) return;
    const result = staffCues(cueState.current, orders);
    cueState.current = result.state;
    if (!staffSound) return;
    const messages = [
      ...result.incoming.map((n) => bippoT('طلب جديد من التليفون: {0}. اقبلو باش تبدا.', [n])),
      ...result.coming.map((n) => bippoT('الزبون {0} راه جاي.', [n])),
      ...result.unreached.map((n) => bippoT('الطلب {0} جاهز والزبون ما شافوش بعد. ناديلو.', [n])),
    ];
    if (!messages.length) return;
    setNotice(messages.join(' '));
    cueAudio.current?.play().catch(() => setStaffSound(false));
  }, [orders, staffSound]);

  async function toggleStaffSound() {
    if (staffSound) {
      setStaffSound(false);
      return;
    }
    cueAudio.current ??= createOrderAudio(toneSource('crystal'));
    cueAudio.current.loop = false;
    try {
      // Browsers only allow sound after a click: play once now to unlock it.
      await cueAudio.current.play();
      setStaffSound(true);
    } catch {
      setNotice(bippoT('تعذر تشغيل الصوت. عاود المحاولة.'));
    }
  }

  async function accept(order) {
    setBusy(true);
    try {
      await acceptOnlineOrder(order.id);
      setOrders((list) =>
        list?.map((o) => (o.id === order.id ? { ...o, accepted_at: new Date().toISOString() } : o)),
      );
      setNotice(bippoT('قبلت الطلب {0}. حضّرو وعلّمو «جاهز».', [order.number]));
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function redeem(order) {
    setBusy(true);
    try {
      const result = await redeemLoyalty(order.id);
      setNotice(
        result?.redeemed
          ? bippoT('تسجّلت المكافأة للطلب {0}. البطاقة بدات من جديد.', [order.number])
          : bippoT('البطاقة مازالت ما كملتش.'),
      );
      setOrders((list) =>
        list?.map((o) => (o.id === order.id ? { ...o, loyalty: { ...o.loyalty, ...result } } : o)),
      );
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function mark(o, status) {
    setBusy(true);
    try {
      await transition(o, status, { clinic: activity.clinic });
      const message = {
        collected: bippoT(
          activity.clinic
            ? 'دخل المريض'
            : service
              ? 'التيكي {0} تسلّم وبقى محفوظ في السجل.'
              : 'الطلب {0} تسلّم وبقى محفوظ في السجل.',
          [o.number],
        ),
        ready: bippoT(
          activity.clinic
            ? 'نادينا الرقم {0}.'
            : service
              ? 'التيكي {0} راه واجد.'
              : 'الطلب {0} راه واجد.',
          [o.number],
        ),
        cancelled:
          activity.clinic && o.status === 'ready'
            ? bippoT('علّمنا أن {0} ما جاش. تقدر ترجّعو للانتظار من السجل.', [o.number])
            : bippoT('الطلب تلغى وبقى محفوظ في السجل.'),
        preparing: activity.clinic
          ? bippoT('رجّعنا {0} للانتظار في آخر الصف.', [o.number])
          : bippoT('الطلب رجع لقيد التحضير.'),
      };
      setNotice(message[status]);
      if (status === 'ready' && cloud) {
        try {
          const result = await retryPush(o.id);
          if (result.failed) {
            setNotice(bippoT('الطلب راه واجد. تعذر إرسال إشعار لبعض الأجهزة؛ تقدر تعاود.'));
          }
        } catch {
          setNotice(
            bippoT(
              'الطلب راه واجد وحالتو محفوظة. إشعار الخلفية غير متاح حاليًا؛ الرنة في الصفحة المفتوحة تبقى متاحة.',
            ),
          );
        }
      }
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function ringAgain(order) {
    setBusy(true);
    try {
      // The waiting screen calls the number again too.
      const onScreen = await recallOrder(order).catch(() => false);
      const canPush = cloud || (sandbox && trialAvailable);
      if (!canPush) {
        setNotice(
          onScreen
            ? bippoT('عاودنا نادينا {0} في الشاشة.', [order.number])
            : bippoT('استنّى شوية قبل ما تعاود الرنّة.'),
        );
        return;
      }
      const result = sandbox ? await ringTrialOrder(order.token) : await retryPush(order.id, true);
      setNotice(
        result.sent > 0
          ? bippoT('أُرسل طلب الإشعار إلى {0} جهاز. هذا ما يثبتش أن الزبون سمعه.', [result.sent])
          : result.failed
            ? bippoT('تعذر إرسال الإشعار. نادِ الزبون من المحل.')
            : bippoT('ما كاش جهاز مفعّل لهذا الطلب.'),
      );
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  // «نداء سريع»: one number, one press. A new number is added and called at
  // once; a number already waiting is called; one already called rings again.
  async function quickCall(number) {
    const action = callAction(orders || [], number);
    if (action.type === 'already') {
      await ringAgain(action.order);
      return true;
    }
    if (action.type === 'ready') {
      await mark(action.order, 'ready');
      return true;
    }
    setBusy(true);
    setNotice('');
    let order;
    try {
      order = await createOrder(number, {});
    } catch (e) {
      setNotice(e.message);
      setBusy(false);
      return false;
    }
    await mark(order, 'ready');
    return true;
  }

  async function addToQueue(event) {
    event.preventDefault();
    const phone = cleanPhone(patient.phone);
    if (phone === false) return setNotice(bippoT('رقم التليفون ماشي صحيح.'));
    setBusy(true);
    setNotice('');
    try {
      const ticket = await addPatient(patient.name, phone);
      if (ticket?.error === 'phone') return setNotice(bippoT('رقم التليفون ماشي صحيح.'));
      if (!ticket) return setNotice(bippoT('تعذر إضافة رقم دور.'));
      setSelected(ticket);
      setPatient({ name: '', phone: '' });
      setNotice(
        ticket.guest_name
          ? bippoT('تزاد {0} برقم {1}.', [ticket.guest_name, ticket.number])
          : bippoT('تزاد رقم الدور {0}.', [ticket.number]),
      );
    } catch (e) {
      setNotice(e.message || bippoT('تعذر تحديث الطابور. عاود المحاولة.'));
    } finally {
      setBusy(false);
    }
  }

  async function manageQueue(operation, room) {
    setBusy(true);
    setNotice('');
    try {
      const ticket = await clinicAction(operation, undefined, undefined, room);
      if (operation === 'add' && ticket) setSelected(ticket);
      // A call means the doctor is examining (the server counts it the same way).
      if (operation === 'next' && ticket && doctor?.status !== 'started')
        setDoctor(cloud ? await doctorInfo(shop?.shop_id) : await setDoctorStatus('started'));
      setNotice(
        ticket
          ? room
            ? bippoT('نادينا الرقم {0} لـ {1}.', [ticket.number, room])
            : bippoT(operation === 'next' ? 'نادينا الرقم {0}.' : 'تزاد رقم الدور {0}.', [
                ticket.number,
              ])
          : bippoT(operation === 'next' ? 'ما كاش مريض يستنّى.' : 'تعذر إضافة رقم دور.'),
      );
    } catch {
      setNotice(bippoT('تعذر تحديث الطابور. عاود المحاولة.'));
    } finally {
      setBusy(false);
    }
  }

  async function togglePriority(order) {
    setBusy(true);
    setNotice('');
    try {
      const done = await setPriority(order, !order.priority);
      if (!done) return setNotice(bippoT('تغيرت حالة الطلب، حدّث الصفحة'));
      setNotice(
        order.priority
          ? bippoT('الرقم {0} رجع لبلاصتو في الدور.', [order.number])
          : bippoT('الرقم {0} عندو أولوية، راه قدّام الدور.', [order.number]),
      );
    } catch {
      setNotice(bippoT('تعذر تحديث الطابور. عاود المحاولة.'));
    } finally {
      setBusy(false);
    }
  }

  async function changeDoctor(status) {
    setBusy(true);
    setNotice('');
    try {
      setDoctor(await setDoctorStatus(status));
    } catch {
      setNotice(bippoT('تعذر تحديث الطابور. عاود المحاولة.'));
    } finally {
      setBusy(false);
    }
  }

  async function togglePause() {
    setBusy(true);
    setNotice('');
    try {
      setPausedOn(await setQueuePaused(!paused));
      setNotice(
        paused
          ? bippoT('رمز QR رجع يعطي أرقام.')
          : bippoT('وقّفنا الأرقام لليوم. اللي عندهم رقم يكمّلو، وتقدر تزيد من هنا.'),
      );
    } catch {
      setNotice(bippoT('تعذر تحديث الطابور. عاود المحاولة.'));
    } finally {
      setBusy(false);
    }
  }

  const rows = orders || [];
  // Plan features for this branch; null while unknown (and in the demo = all on).
  // Only once both the plan and the shop are loaded (both empty must not match).
  const branchPlan =
    paidPlan && shop?.shop_id && paidPlan.branch === shop.shop_id ? paidPlan : null;
  const planFeatures = cloud ? (branchPlan?.features ?? null) : undefined;
  const hasFeature = (key) => !cloud || Boolean(planFeatures?.includes(key));
  const freeBranch = Array.isArray(planFeatures) && !planFeatures.includes('reports');
  const graceUntil = cloud ? (branchPlan?.grace ?? null) : null;
  const current = (order) =>
    !activity.clinic || Date.parse(order.restored_at || order.created_at) > Date.now() - 86400000;
  const laneLabels = activity.clinic
    ? { preparing: bippoT('في الانتظار'), ready: bippoT('تم النداء') }
    : service
      ? { ...statuses, preparing: bippoT('راه يتخدم'), collected: bippoT('تسلّم') }
      : statuses;
  const groups = {
    preparing: rows.filter((order) => order.status === 'preparing' && current(order)),
    ready: rows.filter((order) => order.status === 'ready' && current(order)),
    collected: rows.filter((order) => order.status === 'collected'),
    history: rows.filter(
      (order) =>
        !active(order) &&
        (!freeBranch ||
          Date.parse(
            order.collected_at || order.ready_at || order.restored_at || order.created_at,
          ) >=
            Date.now() - 7 * 86400000),
    ),
  };
  if (activity.clinic) groups.preparing.sort((a, b) => queueCompare(a, b, slots.length > 0));
  const prepTimes = rows
    .map((order) =>
      secondsBetween(
        activity.clinic ? order.restored_at || order.created_at : order.created_at,
        order.ready_at,
      ),
    )
    .filter((value) => value != null);
  const average = prepTimes.length
    ? duration(prepTimes.reduce((total, value) => total + value, 0) / prepTimes.length)
    : '—';
  const tabs = [
    ['assistant', bippoT('المساعد الذكي'), Sparkles],
    [
      'orders',
      activity.clinic
        ? bippoT('الاستقبال')
        : activity.foodService
          ? bippoT('الطلبات')
          : bippoT('التيكيات'),
      List,
    ],
    ...(!activity.clinic ? [['call', bippoT('نداء سريع'), Megaphone]] : []),
    ...(!workspaceData?.staff ? [['features', bippoT('المزايا'), LayoutGrid]] : []),
    ['reports', bippoT('التحليلات'), BarChart3],
    ...(!cloud || (workspaceData?.manager && hasFeature('feedback'))
      ? [['feedback', bippoT('ملاحظات الزبائن'), MessageCircle]]
      : []),
    ['codes', bippoT('الفروع والأكواد'), QrCode],
    ...(workspaceData?.manager ? [['team', bippoT('الفريق'), Users]] : []),
    ...(!workspaceData?.staff
      ? [
          ['customer', bippoT('صفحة الزبون'), Palette],
          ['settings', bippoT('الإعدادات'), Settings],
          ['billing', bippoT('الاشتراك'), CreditCard],
        ]
      : []),
  ];
  const kitchen = tab === 'kitchen' && Boolean(shop && activity.foodService);
  const activeTab = tabs.find(([id]) => id === tab);
  const screenTitle =
    tab === 'customer-screen' ? bippoT('شاشة الزبون (تابلت)') : bippoT('شاشة المطبخ');
  usePanelTitle(tab === 'orders' ? bippoT('لوحة التحكم') : activeTab?.[1] || screenTitle);
  const managerActions = !cloud || (workspaceData && !workspaceData.staff);
  const numberLabel = activity.foodService ? bippoT('رقم الطلب') : bippoT('رقم التيكي');
  const fixedCounter = !activity.clinic && shop?.tracking_mode === 'counter';
  const pendingCounterOrder =
    fixedCounter && rows.find((order) => order.counter_pending && active(order));

  async function signOut() {
    try {
      if (cloud) {
        const { error } = await db.auth.signOut();
        if (error) throw error;
      }
      rememberBranch(null);
      if (!cloud) location.assign('/');
    } catch {
      setWorkspaceError(bippoT('تعذر حفظ التغيير. عاود المحاولة.'));
    }
  }

  async function addOrder(event) {
    event.preventDefault();
    if (pendingCounterOrder) {
      setNotice(counterScanRequired());
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const order = await createOrder(number, { fixedCounter, guestName });
      setSelected(order);
      setNumber('');
      setGuestName('');
      setNotice(bippoT('تزاد الطلب ') + order.number);
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  function orderCard(order) {
    return (
      <article className="merchant-order" key={order.id}>
        <div className="merchant-order-info">
          <DotNumber value={order.number} />
          <div>
            {order.guest_name && <b className="merchant-guest-name">{order.guest_name}</b>}
            {activity.clinic && order.status === 'preparing' && (
              <span className="clinic-place">
                <b>#{groups.preparing.findIndex((row) => row.id === order.id) + 1}</b>
                {order.priority && <b className="clinic-priority">{bippoT('أولوية')}</b>}
                {order.remote && <b className="clinic-remote">{bippoT('من الدار')}</b>}
                {bippoT('يستنّى من {0} د', [waitedMinutes(order)])}
              </span>
            )}
            {activity.clinic && order.status === 'ready' && order.room && (
              <span className="clinic-place">
                <b>{order.room}</b>
              </span>
            )}
            {order.guest_phone && (
              <span className="clinic-phone">
                <a
                  href={'tel:' + order.guest_phone}
                  aria-label={bippoT('اتصل بـ {0}', [order.number])}
                >
                  <Phone size={14} />
                  <span dir="ltr">{order.guest_phone}</span>
                </a>
                <a
                  href={whatsappLink(order.guest_phone)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={bippoT('واتساب {0}', [order.number])}
                >
                  <MessageCircle size={14} />
                  {bippoT('واتساب')}
                </a>
              </span>
            )}
            <time dateTime={order.created_at}>
              {new Date(order.created_at).toLocaleString(bippoLocale, {
                day: '2-digit',
                month: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </time>
            <GuestStatus order={order} unavailable={signalsUnavailable} />
            {order.counter_pending && <small>{bippoT('يستنّى مسح QR')}</small>}
            <OnlineOrderInfo order={order} currency={shop?.menu_currency} />
            {order.loyalty?.redeemed ? (
              <span className="merchant-loyalty done">
                <Gift size={15} aria-hidden="true" />
                {bippoT('المكافأة تصرفت على هذا الطلب')}
              </span>
            ) : order.loyalty?.complete ? (
              <span className="merchant-loyalty">
                <Gift size={15} aria-hidden="true" />
                {bippoT('بطاقتو كاملة: عندو مكافأة')}
                <button
                  type="button"
                  className="button small"
                  disabled={busy}
                  onClick={() => redeem(order)}
                >
                  {bippoT('صرفتها')}
                </button>
              </span>
            ) : order.loyalty ? (
              <small>
                {bippoT('بطاقة الولاء: {0}/{1}', [order.loyalty.stamps, order.loyalty.goal])}
              </small>
            ) : null}
          </div>
        </div>
        <div className="merchant-order-actions">
          {order.status === 'cancelled' ? (
            <>
              <span className="merchant-cancelled-label">
                {order.guest_cancelled_at ? bippoT('لغاه المريض') : statuses.cancelled}
              </span>
              <button
                type="button"
                className="button outline small"
                disabled={busy}
                onClick={() => mark(order, 'preparing')}
              >
                <RotateCcw size={15} />
                {bippoT(activity.clinic ? 'رجّع للانتظار' : 'رجّع للتحضير')}
              </button>
            </>
          ) : order.status === 'collected' ? (
            <>
              <CheckCheck size={20} />
              <span>{activity.clinic ? bippoT('دخل المريض') : laneLabels.collected}</span>
            </>
          ) : (
            <>
              <button
                type="button"
                className="icon-button"
                aria-label={bippoT('رابط الطلب ') + order.number}
                onClick={() => setSelected(order)}
              >
                <ScanLine size={19} />
              </button>
              {order.order_mode && !order.accepted_at && order.status === 'preparing' ? (
                <button
                  type="button"
                  className="button small"
                  disabled={busy}
                  onClick={() => accept(order)}
                >
                  {bippoT('قبول')}
                  <Check size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  className="button small"
                  disabled={busy || order.counter_pending}
                  onClick={() => mark(order, order.status === 'preparing' ? 'ready' : 'collected')}
                >
                  {activity.clinic
                    ? bippoT(order.status === 'preparing' ? 'نادِ' : 'دخل المريض')
                    : bippoT(
                        order.status === 'preparing' ? 'جاهز' : service ? 'تسلّم' : 'تسلّم الطلب',
                      )}
                  <Check size={15} />
                </button>
              )}
              {order.status === 'ready' && (
                <button
                  type="button"
                  className="button outline small"
                  disabled={busy}
                  onClick={() => ringAgain(order)}
                >
                  <BellRing size={16} />
                  {bippoT('بيبيلو مرة تانية')}
                </button>
              )}
              {activity.clinic && order.status === 'ready' && (
                <button
                  type="button"
                  className="button outline small merchant-cancel-order"
                  disabled={busy}
                  onClick={() => mark(order, 'cancelled')}
                >
                  <UserX size={15} />
                  {bippoT('ما جاش')}
                </button>
              )}
              {activity.clinic && order.status === 'preparing' && (
                <button
                  type="button"
                  className={'button outline small' + (order.priority ? ' clinic-priority-on' : '')}
                  disabled={busy}
                  aria-pressed={Boolean(order.priority)}
                  onClick={() => togglePriority(order)}
                >
                  <Star size={15} />
                  {bippoT(order.priority ? 'نحّي الأولوية' : 'أولوية')}
                </button>
              )}
              {order.status === 'preparing' && (
                <button
                  type="button"
                  className="button outline small merchant-cancel-order"
                  disabled={busy}
                  onClick={() => mark(order, 'cancelled')}
                >
                  <X size={15} />
                  {bippoT('إلغاء الطلب')}
                </button>
              )}
            </>
          )}
        </div>
      </article>
    );
  }

  if (tab === 'customer-screen') {
    const activeOrders = rows.filter(active);
    const selectedOrder = activeOrders.find((order) => order.id === screenOrderId);
    const fixed = shop?.tracking_mode === 'counter';
    const url = fixed
      ? ticketLink(sandbox ? 'trial-place/' + trialPlaceId() : counterRoute(shop.shop_id))
      : selectedOrder
        ? ticketLink((sandbox ? 'trial/' : 'track/') + selectedOrder.token)
        : null;
    return (
      <main className="branch-tablet">
        <Brand linked={false} />
        <h1>{bippoT('شاشة الزبون (تابلت)')}</h1>
        {shop?.name && <p>{shop.name}</p>}
        {(shopError || error) && (
          <p role="alert" className="error">
            {shopError || error}
          </p>
        )}
        {shop && !fixed && (
          <label>
            {numberLabel}
            <select
              value={selectedOrder?.id || ''}
              onChange={(event) => setScreenOrderId(event.target.value)}
            >
              <option value="">{bippoT('اختار طلب باش تعرض الكود')}</option>
              {activeOrders.map((order) => (
                <option key={order.id} value={order.id}>
                  {order.number}
                </option>
              ))}
            </select>
          </label>
        )}
        {url && (
          <div className="branch-tablet-qr">
            <QRCodeSVG value={url} size={280} marginSize={4} />
            <p>
              {fixed
                ? bippoT('امسح بعد ما يسجّل الكاشير طلبك، وفعّل التنبيه.')
                : bippoT('امسح الرمز وتابع طلبك')}
            </p>
            {selectedOrder && <strong dir="ltr">{selectedOrder.number}</strong>}
          </div>
        )}
        <a className="button outline" href="/dashboard/codes">
          {bippoT('الفروع والأكواد')}
        </a>
      </main>
    );
  }

  return (
    <div className="merchant-workspace">
      <aside className="merchant-sidebar">
        <Brand linked={false} />
        <BranchSelector
          workspace={workspaceData}
          shop={shop}
          activity={activity.label}
          demo={!cloud}
          onAdd={() => {
            setAddingBranch(true);
            setTab('codes');
          }}
        />{' '}
        <nav aria-label={bippoT('مساحة العمل')}>
          {tabs.map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? 'page' : undefined}
              onClick={() => {
                setAddingBranch(false);
                setAssistantReportPeriod(null);
                setTab(id);
              }}
            >
              <Icon size={18} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="merchant-sidebar-footer">
          <a
            className="merchant-support"
            href={supportWhatsApp}
            target="_blank"
            rel="noopener noreferrer"
          >
            <MessageCircle size={18} />
            <span>
              {bippoT('تواصل معنا')}
              <small dir="ltr">{supportPhone}</small>
            </span>
          </a>
          <button type="button" className="merchant-signout" onClick={signOut}>
            <LogOut size={17} />
            {bippoT(' تسجيل الخروج')}
          </button>
        </div>
      </aside>
      <MobileTabBar
        tabs={tabs}
        current={tab}
        onOpen={(id) => {
          setAddingBranch(false);
          setAssistantReportPeriod(null);
          setTab(id);
          window.scrollTo?.(0, 0);
        }}
        onSignOut={signOut}
      />
      <main className={tab === 'orders' ? 'merchant-main merchant-orders-main' : 'merchant-main'}>
        {(tab !== 'reports' || freeBranch) && (
          <header className="merchant-heading">
            <h1>{activeTab?.[1] || bippoT('شاشة المطبخ')}</h1>
            {tab === 'orders' && (
              <p>
                {freeBranch
                  ? bippoT('الباقة المجانية · سجل آخر 7 أيام')
                  : cloud
                    ? bippoT('آخر 200 طلب · السجل الكامل والإحصاءات في التقارير')
                    : bippoT('وضع تجريبي · البيانات في هذا المتصفح فقط')}
              </p>
            )}
          </header>
        )}
        {tab === 'orders' && <ShopAnnouncements key={shop?.shop_id || 'shop'} />}
        {graceUntil && managerActions && (
          <p className="notice plan-grace" role="status">
            {bippoT(
              'اشتراكك كمل. باقتك تبقى تخدم حتى {0}، ومن بعد يرجع المحل للباقة المجانية. جدّد من «الاشتراك».',
              [
                new Date(graceUntil).toLocaleDateString(bippoLocale, {
                  timeZone: 'Africa/Algiers',
                }),
              ],
            )}
          </p>
        )}
        {tab === 'call' && !activity.clinic && (
          <QuickCall
            calls={calledOrders(orders || [])}
            waiting={waitingOrders(orders || [])}
            busy={busy}
            onCall={quickCall}
            onCollect={(order) => mark(order, 'collected')}
            onRingAgain={ringAgain}
            venue={shop?.name}
            notice={notice}
            labelNumber={bippoT('رقم الفاتورة')}
          />
        )}
        {workspaceError && (
          <p role="alert" className="error">
            {workspaceError}
          </p>
        )}
        {tab === 'team' && <MerchantTeam workspace={workspaceData} refresh={refreshWorkspace} />}
        {tab === 'feedback' && activeTab && <MerchantFeedback key={shop?.shop_id} />}
        {tab === 'features' && managerActions && (
          <MerchantFeatures
            key={shop?.shop_id}
            features={cloud ? planFeatures : null}
            onOpen={setTab}
            onSaved={setShop}
          />
        )}
        {tab === 'reports' &&
          (freeBranch ? (
            <div className="panel">
              <p>{bippoT('التحليلات وتصدير CSV ضمن الباقة الاحترافية.')}</p>
              <a
                className="button small"
                href={supportWhatsApp}
                target="_blank"
                rel="noopener noreferrer"
              >
                {bippoT('اطلب التفعيل عبر واتساب')}
              </a>
            </div>
          ) : (
            <Reports clinic={activity.clinic} initialPeriod={assistantReportPeriod} />
          ))}
        {tab === 'billing' && managerActions && (
          <MerchantSubscription
            shopId={workspaceData?.home || shop?.shop_id}
            shopError={shopError}
            branchCount={workspaceData?.branches?.length ?? (!cloud ? 1 : undefined)}
          />
        )}
        {tab === 'assistant' && (
          <>
            <MerchantAssistant
              key={shop?.shop_id || 'local'}
              shop={shop}
              clinic={activity.clinic}
              insightsEnabled={!cloud || Boolean(workspaceData?.manager && hasFeature('reports'))}
              feedbackEnabled={tabs.some(([id]) => id === 'feedback')}
              canManage={Boolean(managerActions)}
              paid={!cloud || Boolean(branchPlan?.enabled)}
              onSaved={setShop}
              navigate={(target, period) => {
                setAssistantReportPeriod(period || null);
                setTab(target);
              }}
            />
            <section className="panel merchant-setup">
              <h2>{bippoT('جهّز محلك')}</h2>
              <ol>
                {[
                  ['codes', bippoT('حضّر طريقة مشاركة الرمز')],
                  ...(managerActions ? [['customer', bippoT('خصّص صفحة الزبون')]] : []),
                  ['orders', bippoT('جرّب أول تيكي')],
                  ['reports', bippoT('التحليلات')],
                ].map(([id, label]) => (
                  <li key={id}>
                    <span>{label}</span>
                    <button
                      type="button"
                      className="button outline small"
                      onClick={() => {
                        setAddingBranch(false);
                        setTab(id);
                      }}
                    >
                      {tabs.find(([key]) => key === id)?.[1]}
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          </>
        )}
        {tab === 'kitchen' && (
          <>
            {shopError && (
              <p role="alert" className="error">
                {shopError}
              </p>
            )}
            {(!shop || !orders) && !shopError && !error && (
              <p role="status">{bippoT('نحمّلو الطلبات…')}</p>
            )}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            {shop && !activity.foodService && <p>{bippoT('شاشة المطبخ متاحة لأنشطة الأكل.')}</p>}
            {kitchen && orders && (
              <div className="merchant-board">
                {['preparing', 'ready'].map((status) => (
                  <section key={status} className={'merchant-lane ' + status}>
                    <header>
                      <h2>{statuses[status]}</h2>
                      <span>{groups[status].length}</span>
                    </header>
                    {groups[status].length ? (
                      groups[status].map((order) => (
                        <article className="merchant-order" key={order.id}>
                          <div className="merchant-order-info">
                            <DotNumber value={order.number} />
                            {order.guest_name && (
                              <b className="merchant-guest-name">{order.guest_name}</b>
                            )}
                            <OnlineOrderInfo order={order} currency={shop?.menu_currency} />
                          </div>
                          {status === 'preparing' && order.order_mode && !order.accepted_at ? (
                            <button
                              type="button"
                              className="button"
                              disabled={busy}
                              onClick={() => accept(order)}
                            >
                              <Check size={18} />
                              {bippoT('قبول')}
                            </button>
                          ) : status === 'preparing' ? (
                            <button
                              type="button"
                              className="button"
                              disabled={busy}
                              onClick={() => mark(order, 'ready')}
                            >
                              <ChefHat size={18} />
                              {bippoT('جاهز')}
                            </button>
                          ) : (
                            <Check size={22} />
                          )}
                        </article>
                      ))
                    ) : (
                      <p>{bippoT('ما كاش طلبات بهاذ الحالة')}</p>
                    )}
                  </section>
                ))}
              </div>
            )}
          </>
        )}
        {managerActions && tab === 'settings' && <ShopSettings onSaved={setShop} />}
        {managerActions && tab === 'customer' && <CustomerDesigner onSaved={setShop} />}
        {tab === 'codes' && (
          <MerchantCodes
            shop={shop}
            error={shopError}
            workspace={workspaceData}
            refresh={refreshWorkspace}
            onSaved={setShop}
            canManage={managerActions}
            foodService={activity.foodService}
            adding={addingBranch}
            setAdding={setAddingBranch}
          />
        )}
        {tab === 'orders' && (
          <>
            <details className="panel merchant-setup" open={orders?.length === 0 || undefined}>
              <summary>{bippoT('جهّز محلك')}</summary>
              <ol>
                <li>
                  <span>{bippoT('حضّر طريقة مشاركة الرمز')}</span>
                  <button
                    type="button"
                    className="button outline small"
                    onClick={() => setTab('codes')}
                  >
                    {bippoT('الفروع والأكواد')}
                  </button>
                </li>
                {managerActions && (
                  <li>
                    <span>{bippoT('خصّص صفحة الزبون')}</span>
                    <button
                      type="button"
                      className="button outline small"
                      onClick={() => setTab('customer')}
                    >
                      {bippoT('صفحة الزبون')}
                    </button>
                  </li>
                )}
                <li>
                  <span>{bippoT('جرّب أول تيكي')}</span>
                  <button
                    type="button"
                    className="button outline small"
                    onClick={() =>
                      activity.clinic
                        ? manageQueue('add')
                        : document.getElementById('merchant-ticket-number')?.focus()
                    }
                  >
                    {activity.clinic ? bippoT('أضف رقم دور') : numberLabel}
                  </button>
                </li>
              </ol>
            </details>
            <div className="merchant-metrics">
              {[
                [laneLabels.preparing, groups.preparing.length, Clock],
                [laneLabels.ready, groups.ready.length, Check],
                [
                  bippoT(activity.clinic ? 'اللي دخلوا' : 'تسلّم وبقى في السجل'),
                  groups.collected.length,
                  CheckCheck,
                ],
                [
                  bippoT(
                    activity.clinic
                      ? 'متوسط الانتظار قبل النداء'
                      : service
                        ? 'متوسط مدة الخدمة'
                        : 'متوسط التحضير',
                  ),
                  average,
                  BarChart3,
                ],
              ].map(([label, value, Icon]) => (
                <article key={label}>
                  <Icon size={17} />
                  <span>{label}</span>
                  <strong>{orders ? value : '—'}</strong>
                </article>
              ))}
            </div>
            {activity.clinic ? (
              <div className="merchant-entry panel">
                <div className="clinic-calls">
                  {rooms.length ? (
                    rooms.map((room) => (
                      <button
                        key={room}
                        className="button"
                        type="button"
                        disabled={busy || !groups.preparing.length}
                        onClick={() => manageQueue('next', room)}
                      >
                        <BellRing size={18} />
                        {bippoT('نادِ التالي لـ {0}', [room])}
                      </button>
                    ))
                  ) : (
                    <button
                      className="button"
                      type="button"
                      disabled={busy || !groups.preparing.length}
                      onClick={() => manageQueue('next')}
                    >
                      <BellRing size={18} />
                      {bippoT('نادِ التالي')}
                    </button>
                  )}
                  <button
                    className={'button outline' + (paused ? ' clinic-paused' : '')}
                    type="button"
                    disabled={busy}
                    aria-pressed={paused}
                    onClick={togglePause}
                  >
                    {paused ? <CirclePlay size={18} /> : <CirclePause size={18} />}
                    {paused ? bippoT('عاود افتح الأرقام') : bippoT('وقّف الأرقام')}
                  </button>
                </div>
                {slots.length > 0 && (
                  <p className="clinic-slots-note">
                    {bippoT('أرقام محجوزة للي يحجزو من الدار، تخطاهم في الورق: {0}', [
                      slots.join('، '),
                    ])}
                  </p>
                )}
                <div
                  className="clinic-doctor"
                  role="group"
                  aria-label={bippoT('المرضى يشوفو حالة الطبيب في تليفوناتهم')}
                >
                  <span>{bippoT('المرضى يشوفو حالة الطبيب في تليفوناتهم')}</span>
                  {[
                    ['away', bippoT('الطبيب مازال ما وصلش')],
                    ['arrived', bippoT('الطبيب وصل')],
                    ['started', bippoT('بدا الفحص')],
                  ].map(([status, label]) => (
                    <button
                      key={status}
                      type="button"
                      className={'button outline small' + (doctor?.status === status ? ' on' : '')}
                      aria-pressed={doctor?.status === status}
                      disabled={busy}
                      onClick={() => changeDoctor(status)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {paused && (
                  <p className="clinic-paused-note" role="status">
                    {bippoT('رمز QR موقف لليوم: المرضى الجدد ما ياخذوش رقم من التليفون.')}
                  </p>
                )}
                <form className="clinic-add" onSubmit={addToQueue}>
                  <label>
                    {bippoT('اسم المريض (اختياري)')}
                    <input
                      maxLength={40}
                      autoComplete="off"
                      placeholder={bippoT('مثلًا أمينة')}
                      value={patient.name}
                      onChange={(e) => setPatient({ ...patient, name: e.target.value })}
                    />
                  </label>
                  <label>
                    {bippoT('التليفون (اختياري)')}
                    <input
                      type="tel"
                      dir="ltr"
                      inputMode="tel"
                      maxLength={20}
                      autoComplete="off"
                      placeholder="0550 12 34 56"
                      value={patient.phone}
                      onChange={(e) => setPatient({ ...patient, phone: e.target.value })}
                    />
                  </label>
                  <button className="button outline" disabled={busy}>
                    <Plus size={18} />
                    {bippoT('أضف رقم دور')}
                  </button>
                </form>
              </div>
            ) : (
              <form className="merchant-entry panel" onSubmit={addOrder}>
                <label>
                  {numberLabel}
                  <input
                    id="merchant-ticket-number"
                    placeholder={bippoT('مثلًا 104')}
                    inputMode="numeric"
                    maxLength={4}
                    value={number}
                    onChange={(e) => setNumber(e.target.value)}
                    required
                  />
                </label>
                <label className="merchant-guest-field">
                  {bippoT('اسم الزبون (اختياري)')}
                  <input
                    id="merchant-guest-name"
                    placeholder={bippoT('مثلًا كريم')}
                    maxLength={40}
                    autoComplete="off"
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="button outline merchant-auto-number"
                  title={bippoT('الرقم التلقائي')}
                  aria-label={bippoT('الرقم التلقائي')}
                  onClick={() => {
                    const next = nextOrderNumber(rows);
                    if (next) setNumber(next);
                    document.getElementById('merchant-ticket-number')?.focus();
                  }}
                >
                  <Hash size={17} />
                </button>
                <button className="button" disabled={busy || !shop}>
                  <Plus size={18} />
                  {activity.foodService ? bippoT(' زيد الطلب') : bippoT(' زيد التيكي')}
                </button>
              </form>
            )}
            <button
              type="button"
              className={'merchant-sound-toggle' + (staffSound ? ' enabled' : '')}
              aria-pressed={staffSound}
              onClick={toggleStaffSound}
              title={bippoT('صوت كي يقول الزبون «راني جاي» ولا كي ما يوصلوش التنبيه.')}
            >
              {staffSound ? <Volume2 size={16} /> : <VolumeX size={16} />}
              {staffSound ? bippoT('التنبيه الصوتي مفعّل') : bippoT('نبّهني بصوت')}
            </button>
            {pendingCounterOrder && (
              <p role="status" className="notice">
                {bippoT('الطلب {0} يستنّى مسح QR الثابت باش تقدر تزيد طلب جديد.', [
                  pendingCounterOrder.number,
                ])}
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {bippoT('تعذر التحديث: ')}
                {error}
              </p>
            )}
            {!orders ? (
              <p>{bippoT('نحمّلو الطلبات…')}</p>
            ) : (
              <>
                <div className="merchant-board">
                  {['preparing', 'ready'].map((status) => (
                    <section key={status} className={'merchant-lane ' + status}>
                      <header>
                        <h2>{laneLabels[status]}</h2>
                        <span>{groups[status].length}</span>
                      </header>
                      {groups[status].length ? (
                        groups[status].map(orderCard)
                      ) : (
                        <p>{bippoT('ما كاش طلبات بهاذ الحالة')}</p>
                      )}
                    </section>
                  ))}
                </div>
                <details className="panel merchant-history">
                  <summary>
                    {bippoT('سجل الطلبات')} · {groups.history.length}
                  </summary>
                  {groups.history.map(orderCard)}
                </details>
              </>
            )}
          </>
        )}
        <p role="status" className="notice">
          {notice}
        </p>
        {selected && (
          <Share
            order={rows.find((order) => order.id === selected.id) || selected}
            close={() => setSelected(null)}
          />
        )}
      </main>
    </div>
  );
}

// Phones only (CSS): the main tabs stay one tap away at the bottom of the
// screen; the rest open from «المزيد».
const barTabs = ['orders', 'call', 'assistant', 'reports'];
function MobileTabBar({ tabs, current, onOpen, onSignOut }) {
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!more) return;
    const close = (event) => event.key === 'Escape' && setMore(false);
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [more]);
  const main = barTabs.map((id) => tabs.find(([tab]) => tab === id)).filter(Boolean);
  const rest = tabs.filter(([id]) => !barTabs.includes(id));
  const inMore = rest.some(([id]) => id === current);
  const open = (id) => {
    setMore(false);
    onOpen(id);
  };
  return (
    <>
      <nav className="merchant-tabbar" aria-label={bippoT('التنقل السريع')}>
        {main.map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            aria-current={current === id ? 'page' : undefined}
            onClick={() => open(id)}
          >
            <Icon size={21} aria-hidden="true" />
            <span>{id === 'assistant' ? bippoT('المساعد') : label}</span>
          </button>
        ))}
        <button
          type="button"
          aria-expanded={more}
          aria-current={inMore && !more ? 'page' : undefined}
          onClick={() => setMore((value) => !value)}
        >
          <Ellipsis size={21} aria-hidden="true" />
          <span>{bippoT('المزيد')}</span>
        </button>
      </nav>
      {more && (
        <div className="merchant-more" role="presentation" onClick={() => setMore(false)}>
          <div
            className="merchant-more-sheet"
            role="dialog"
            aria-label={bippoT('المزيد')}
            onClick={(event) => event.stopPropagation()}
          >
            {rest.map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                aria-current={current === id ? 'page' : undefined}
                onClick={() => open(id)}
              >
                <Icon size={19} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
            <a href={supportWhatsApp} target="_blank" rel="noopener noreferrer">
              <MessageCircle size={19} aria-hidden="true" />
              <span>{bippoT('تواصل معنا')}</span>
            </a>
            <button type="button" className="merchant-more-signout" onClick={onSignOut}>
              <LogOut size={19} aria-hidden="true" />
              <span>{bippoT(' تسجيل الخروج')}</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
