import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Lock,
  Unlock,
  Gift,
  Timer,
  Play,
  Square,
  RotateCw,
  Volume2,
  VolumeX,
  Check,
  Mic,
  AlertTriangle,
  Sun,
  Moon,
  ArrowLeft,
  Users,
  Trophy,
  FlaskConical,
} from 'lucide-react';
import {
  AttendeeRegistration,
  LuckyDrawRecord,
  PartyConfig,
  Prize,
} from '../types/party';
import { soundFX } from '../utils/audio';
import { usePreferences } from '../contexts/PreferencesContext';
import { PartyDialogModal, PartyDialogState } from './PartyDialogModal';

interface McControlScreenProps {
  config: PartyConfig;
  prizes: Prize[];
  luckyWinners: LuckyDrawRecord[];
  eligibleCandidates: AttendeeRegistration[];
  isAdminLoggedIn?: boolean;
  onUpdateConfig: (config: PartyConfig) => void;
  onForfeitAndBlockWinner: (record: LuckyDrawRecord) => Promise<void> | void;
  onBackToAdmin?: () => void;
}

export const McControlScreen: React.FC<McControlScreenProps> = ({
  config,
  prizes,
  luckyWinners,
  eligibleCandidates,
  isAdminLoggedIn = false,
  onUpdateConfig,
  onForfeitAndBlockWinner,
  onBackToAdmin,
}) => {
  const { t, theme, toggleTheme } = usePreferences();
  const [muted, setMuted] = useState(soundFX.getMuted());
  const [prizeFilter, setPrizeFilter] = useState<'available' | 'all'>('available');
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [claimSecondsLeft, setClaimSecondsLeft] = useState<number | null>(null);
  const [expiredWinnerPrompt, setExpiredWinnerPrompt] = useState<LuckyDrawRecord | null>(null);
  const [isForfeiting, setIsForfeiting] = useState(false);
  const shownTimeoutForWinnerRef = useRef<string | null>(null);
  const prevWinnerIdRef = useRef<string | null>(luckyWinners[0]?.id || null);

  const [dialog, setDialog] = useState<PartyDialogState>({
    isOpen: false,
    mode: 'alert',
    variant: 'info',
    title: '',
    message: '',
  });

  const getTrueRemaining = (prize: Prize | undefined | null): number => {
    if (!prize) return 0;
    const drawnCount = luckyWinners.filter((w) => w.prizeId === prize.id).length;
    return Math.min(prize.remaining, Math.max(0, prize.quantity - drawnCount));
  };

  const activePrize = useMemo(() => {
    if (config.isVipTriggerActive && config.vipActivePrizeId) {
      const armed = prizes.find((p) => p.id === config.vipActivePrizeId);
      if (armed) return armed;
    }
    return (
      prizes.find((p) => getTrueRemaining(p) > 0) ||
      prizes.find((p) => p.id === config.vipActivePrizeId) ||
      prizes[0] ||
      null
    );
  }, [prizes, config.isVipTriggerActive, config.vipActivePrizeId, luckyWinners]);

  const activePrizeRemaining = getTrueRemaining(activePrize);
  const latestWinner = luckyWinners.length > 0 ? luckyWinners[0] : null;
  const totalRemainingPrizes = useMemo(
    () => prizes.reduce((sum, p) => sum + getTrueRemaining(p), 0),
    [prizes, luckyWinners]
  );

  const availablePrizes = useMemo(
    () => prizes.filter((p) => getTrueRemaining(p) > 0),
    [prizes, luckyWinners]
  );

  const visiblePrizes = prizeFilter === 'available' ? availablePrizes : prizes;

  // Gentle chime when a new winner arrives from the Executive phone
  useEffect(() => {
    const newest = luckyWinners[0];
    if (!newest) {
      prevWinnerIdRef.current = null;
      return;
    }
    if (prevWinnerIdRef.current && prevWinnerIdRef.current !== newest.id) {
      soundFX.playCelebrationChime();
    }
    prevWinnerIdRef.current = newest.id;
  }, [luckyWinners]);

  // Real-time 60-second claim countdown synced with Firestore
  useEffect(() => {
    const endAtStr = config.claimCountdownEndAt?.trim();
    if (!endAtStr) {
      setClaimSecondsLeft(null);
      shownTimeoutForWinnerRef.current = null;
      return;
    }

    const endMs = Date.parse(endAtStr);
    if (!Number.isFinite(endMs)) {
      setClaimSecondsLeft(null);
      return;
    }

    const tick = () => {
      const diffMs = endMs - Date.now();
      const secs = Math.max(0, Math.ceil(diffMs / 1000));
      setClaimSecondsLeft((prev) => (prev === secs ? prev : secs));

      if (secs === 0) {
        const targetWinnerId = config.claimCountdownWinnerId;
        const targetWinner =
          luckyWinners.find((w) => w.id === targetWinnerId) || luckyWinners[0] || null;
        if (targetWinner && shownTimeoutForWinnerRef.current !== targetWinner.id) {
          shownTimeoutForWinnerRef.current = targetWinner.id;
          soundFX.playCountdownTick(true);
          setExpiredWinnerPrompt(targetWinner);
        }
      }
    };

    tick();
    const interval = setInterval(tick, 500);
    return () => clearInterval(interval);
  }, [config.claimCountdownEndAt, config.claimCountdownWinnerId, luckyWinners]);

  const handleToggleSound = () => {
    const next = !muted;
    setMuted(next);
    soundFX.setMuted(next);
  };

  const handleSelectPrize = (prize: Prize) => {
    const rem = getTrueRemaining(prize);
    if (rem <= 0) return;
    soundFX.playClick();
    onUpdateConfig({
      ...config,
      vipActivePrizeId: prize.id,
    });
  };

  const handleCloseRegistrationQuick = () => {
    soundFX.playClick();
    onUpdateConfig({
      ...config,
      isRegistrationOpen: false,
    });
  };

  const handleToggleVipButton = () => {
    soundFX.playClick();
    const nextUnlock = !config.isVipTriggerActive;

    if (nextUnlock) {
      if (config.isRegistrationOpen) {
        setDialog({
          isOpen: true,
          mode: 'confirm',
          variant: 'warning',
          title: t('ปิดรับลงทะเบียนและเปิดปุ่มผู้บริหาร?', 'Close Check-in & Unlock VIP?'),
          message: t(
            'ขณะนี้ระบบยังเปิดรับลงทะเบียนอยู่ ต้องการปิดรับลงทะเบียนและปลดล็อคปุ่มผู้บริหารทันทีเลยหรือไม่?',
            'Registration is still open. Close check-in and unlock the Executive VIP button now?'
          ),
          confirmText: t('ปิดลงทะเบียนและปลดล็อค', 'Close & Unlock'),
          cancelText: t('ยกเลิก', 'Cancel'),
          onConfirmAction: () => {
            const target = availablePrizes[0];
            if (!target) return;
            onUpdateConfig({
              ...config,
              isRegistrationOpen: false,
              isVipTriggerActive: true,
              vipActivePrizeId: target.id,
              claimCountdownEndAt: '',
              claimCountdownWinnerId: '',
              claimCountdownPrizeId: '',
            });
          },
        });
        return;
      }

      if (eligibleCandidates.length === 0) {
        setDialog({
          isOpen: true,
          mode: 'alert',
          variant: 'warning',
          title: t('ยังไม่มีผู้มีสิทธิ์ลุ้นรางวัล', 'No Eligible Candidates'),
          message: t(
            'ยังไม่มีผู้ลงทะเบียนที่พร้อมลุ้นรางวัลในระบบ',
            'There are no eligible checked-in attendees available to draw.'
          ),
        });
        return;
      }

      const targetPrize = availablePrizes[0];

      if (!targetPrize) {
        setDialog({
          isOpen: true,
          mode: 'alert',
          variant: 'warning',
          title: t('ของรางวัลหมดแล้ว', 'All Prizes Claimed'),
          message: t(
            'ของรางวัลทั้งหมดถูกแจกครบทุกรายการแล้ว',
            'All prizes have already been awarded.'
          ),
        });
        return;
      }

      onUpdateConfig({
        ...config,
        isVipTriggerActive: true,
        vipActivePrizeId: targetPrize.id,
        claimCountdownEndAt: '',
        claimCountdownWinnerId: '',
        claimCountdownPrizeId: '',
      });
      return;
    }

    onUpdateConfig({
      ...config,
      isVipTriggerActive: false,
      vipActivePrizeId: activePrize?.id || config.vipActivePrizeId,
    });
  };

  const handleStartCountdown = () => {
    if (!latestWinner) return;
    soundFX.playClick();
    shownTimeoutForWinnerRef.current = null;
    setExpiredWinnerPrompt(null);
    onUpdateConfig({
      ...config,
      claimCountdownEndAt: new Date(Date.now() + 60000).toISOString(),
      claimCountdownWinnerId: latestWinner.id,
      claimCountdownPrizeId: latestWinner.prizeId,
    });
  };

  const handleStopCountdown = () => {
    soundFX.playClick();
    shownTimeoutForWinnerRef.current = null;
    setClaimSecondsLeft(null);
    setExpiredWinnerPrompt(null);
    onUpdateConfig({
      ...config,
      claimCountdownEndAt: '',
      claimCountdownWinnerId: '',
      claimCountdownPrizeId: '',
    });
  };

  const executeForfeit = async (winnerRecord: LuckyDrawRecord) => {
    if (isForfeiting) return;
    setIsForfeiting(true);
    setExpiredWinnerPrompt(null);
    shownTimeoutForWinnerRef.current = null;
    setClaimSecondsLeft(null);
    try {
      await onForfeitAndBlockWinner(winnerRecord);
      soundFX.playCelebrationChime();
    } finally {
      setIsForfeiting(false);
    }
  };

  const requestForfeitLatest = () => {
    if (!latestWinner) return;
    soundFX.playClick();
    setDialog({
      isOpen: true,
      mode: 'confirm',
      variant: 'danger',
      title: t('ยืนยันการสละสิทธิ์ & จับรางวัลใหม่', 'Confirm Forfeit & Re-Draw'),
      message: t(
        `ตัดสิทธิ์ "${latestWinner.winnerName}" (${latestWinner.employeeId}) คืนรางวัล "${latestWinner.prizeName}" และปลดล็อคปุ่มผู้บริหารสำหรับจับใหม่ทันทีใช่หรือไม่?`,
        `Disqualify "${latestWinner.winnerName}" (${latestWinner.employeeId}), return "${latestWinner.prizeName}", and unlock the VIP button for a replacement draw?`
      ),
      confirmText: t('ตัดสิทธิ์ & ปลดล็อคปุ่มผู้บริหาร', 'Forfeit & Unlock VIP'),
      cancelText: t('ยกเลิก', 'Cancel'),
      onConfirmAction: () => executeForfeit(latestWinner),
    });
  };

  const isCountdownActiveForLatest =
    claimSecondsLeft !== null &&
    latestWinner !== null &&
    (!config.claimCountdownWinnerId || config.claimCountdownWinnerId === latestWinner.id);

  const hasValidActivePrizeImg = Boolean(
    activePrize?.imageUrl && !brokenImages[activePrize.id]
  );

  return (
    <div className="min-h-[100dvh] w-full bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Compact Sticky Top App Bar (<= 56px, clean 2-zone mobile header) */}
      <header className="sticky top-0 z-30 h-14 w-full bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-5xl mx-auto h-full px-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {isAdminLoggedIn && onBackToAdmin ? (
              <button
                type="button"
                onClick={() => {
                  soundFX.playClick();
                  onBackToAdmin();
                }}
                className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer shrink-0"
                aria-label={t('กลับหน้าแอดมิน', 'Back to Admin')}
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            ) : (
              <div className="w-9 h-9 rounded-xl bg-slate-900 dark:bg-amber-400 text-white dark:text-slate-950 flex items-center justify-center shrink-0">
                <Mic className="w-4 h-4" />
              </div>
            )}
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate leading-tight">
                {t('รีโมทควบคุมสำหรับพิธีกร', 'MC Stage Remote')}
              </h1>
              <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {config.eventName}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleToggleSound}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              aria-label={muted ? t('เปิดเสียง', 'Unmute') : t('ปิดเสียง', 'Mute')}
            >
              {muted ? (
                <VolumeX className="w-5 h-5 text-rose-600 dark:text-rose-400" />
              ) : (
                <Volume2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                soundFX.playClick();
                toggleTheme();
              }}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              aria-label={t('สลับธีมสี', 'Toggle theme')}
            >
              {theme === 'dark' ? (
                <Sun className="w-5 h-5 text-amber-400" />
              ) : (
                <Moon className="w-5 h-5 text-slate-700" />
              )}
            </button>
          </div>
        </div>
      </header>

      {config.isSimulationMode && (
        <div className="w-full bg-amber-500 text-slate-950 py-1.5 px-4 flex items-center justify-center gap-2 text-xs font-extrabold">
          <FlaskConical className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {t('โหมดจำลอง (SIMULATION MODE) — กำลังซ้อมระบบจับรางวัล', 'SIMULATION MODE — Dry-run rehearsal active')}
          </span>
        </div>
      )}

      {/* Main Content Area: Clean Single Column on Mobile, Balanced 2-Column Control Deck on Tablet/Desktop */}
      <div className="flex-1 w-full max-w-5xl mx-auto px-4 py-4 sm:py-6 pb-10">
        {/* Quiet inline summary line (zero pill boxes) */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 mb-4 px-0.5">
          <div className="flex items-center gap-2 font-medium tabular-nums">
            <span className="inline-flex items-center gap-1 text-slate-900 dark:text-slate-100 font-semibold">
              <Users className="w-3.5 h-3.5 text-slate-500" />
              {t(`พร้อมสุ่ม ${eligibleCandidates.length} คน`, `${eligibleCandidates.length} eligible`)}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {t(`รางวัลคงเหลือ ${totalRemainingPrizes} ชิ้น`, `${totalRemainingPrizes} prizes left`)}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {t(`แจกแล้ว ${luckyWinners.length}`, `${luckyWinners.length} won`)}
            </span>
          </div>
          <span
            className={`font-semibold ${
              config.isRegistrationOpen
                ? 'text-amber-700 dark:text-amber-300'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {config.isRegistrationOpen
              ? t('ลงทะเบียน: เปิดอยู่', 'Check-in: Open')
              : t('ลงทะเบียน: ปิดแล้ว (พร้อมสุ่ม)', 'Check-in: Closed (Ready)')}
          </span>
        </div>

        {/* Gentle 1-tap Registration Close prompt if still open */}
        {config.isRegistrationOpen && (
          <div className="mb-4 p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs sm:text-sm text-amber-950 dark:text-amber-100">
              <span className="font-bold block">
                {t('ระบบลงทะเบียนยังเปิดอยู่', 'Registration is still open')}
              </span>
              <span className="text-amber-800 dark:text-amber-200/80 text-xs">
                {t(
                  'ปิดรับลงทะเบียนก่อนเพื่อเปิดสิทธิ์ปุ่มผู้บริหาร',
                  'Close check-in before unlocking the Executive button'
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCloseRegistrationQuick}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs whitespace-nowrap shrink-0 transition active:scale-[0.98] cursor-pointer"
            >
              {t('ปิดลงทะเบียนตอนนี้', 'Close Registration Now')}
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT / PRIMARY COLUMN ON MOBILE: VIP Button Control + Countdown */}
          <div className="lg:col-span-7 space-y-5">
            {/* 1. PRIMARY ANCHOR: EXECUTIVE VIP BUTTON CONTROL */}
            <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  {t('1. ควบคุมปุ่มผู้บริหาร', '1. Executive VIP Button')}
                </h2>
                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-bold ${
                    config.isVipTriggerActive
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {config.isVipTriggerActive ? (
                    <>
                      <Unlock className="w-3.5 h-3.5" />
                      <span>{t('เปิดให้กดอยู่', 'Unlocked')}</span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" />
                      <span>{t('ล็อกอยู่', 'Locked')}</span>
                    </>
                  )}
                </span>
              </div>

              {/* Active Prize Preview */}
              {activePrize ? (
                <div className="flex items-center gap-3.5 pb-4 mb-4 border-b border-slate-100 dark:border-slate-800">
                  <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                    {hasValidActivePrizeImg ? (
                      <img
                        src={activePrize.imageUrl}
                        alt={activePrize.name}
                        className="w-full h-full object-contain p-1"
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setBrokenImages((prev) => ({ ...prev, [activePrize.id]: true }))
                        }
                      />
                    ) : (
                      <Gift className="w-7 h-7 text-slate-400 dark:text-slate-500" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {t('รางวัลรอบนี้', 'Active Prize')} · {activePrize.tier}
                    </div>
                    <div className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white leading-snug truncate">
                      {activePrize.name}
                    </div>
                    <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 mt-0.5">
                      {t(
                        `คงเหลือ ${activePrizeRemaining} / ${activePrize.quantity} ชิ้น`,
                        `Remaining ${activePrizeRemaining} / ${activePrize.quantity}`
                      )}
                      {activePrize.sponsor ? ` · ${activePrize.sponsor}` : ''}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-4 mb-4 border-b border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  {t('ยังไม่มีรายการของรางวัลในระบบ', 'No prizes configured yet')}
                </div>
              )}

              {/* Giant One-Thumb Primary CTA */}
              <button
                type="button"
                onClick={handleToggleVipButton}
                className={`w-full min-h-[60px] px-5 py-3.5 rounded-xl font-extrabold text-base flex items-center justify-center gap-2.5 transition-transform active:scale-[0.98] cursor-pointer shadow-sm ${
                  config.isVipTriggerActive
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                }`}
              >
                {config.isVipTriggerActive ? (
                  <>
                    <Lock className="w-5 h-5 shrink-0" />
                    <span>{t('ล็อกปุ่มผู้บริหารชั่วคราว', 'Lock VIP Button')}</span>
                  </>
                ) : (
                  <>
                    <Unlock className="w-5 h-5 shrink-0" />
                    <span>{t('ปลดล็อคปุ่มผู้บริหาร (เริ่มจับรอบนี้)', 'Unlock VIP Button for Round')}</span>
                  </>
                )}
              </button>

              <p className="text-xs text-slate-500 dark:text-slate-400 mt-2.5 text-center leading-relaxed">
                {config.isVipTriggerActive
                  ? t(
                      'จอ LIVE แสดงรูปรางวัลนี้แล้ว และผู้บริหารสามารถกดสุ่มได้ทันที',
                      'LIVE screen is showing this prize and the executive can tap now.'
                    )
                  : t(
                      'กดปลดล็อคเมื่อพร้อมให้ผู้บริหารกดสุ่ม ปุ่มจะล็อกกลับอัตโนมัติหลังได้ผู้โชคดี',
                      'Tap to unlock when ready. Button locks automatically after each draw.'
                    )}
              </p>
            </section>

            {/* 2. LATEST WINNER & 60-SECOND CLAIM COUNTDOWN */}
            <section className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  {t('2. ผู้โชคดีล่าสุด & จับเวลาถอยหลัง', '2. Latest Winner & Countdown')}
                </h2>
                {latestWinner && (
                  <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {t(`รอบที่ ${latestWinner.round}`, `Round #${latestWinner.round}`)}
                  </span>
                )}
              </div>

              {latestWinner ? (
                <>
                  {/* Stage-Readable Winner Card */}
                  <div className="flex items-center gap-3.5 pb-4 mb-4 border-b border-slate-100 dark:border-slate-800">
                    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shrink-0">
                      {latestWinner.selfieUrl ? (
                        <img
                          src={latestWinner.selfieUrl}
                          alt={latestWinner.winnerName}
                          className="w-full h-full object-cover"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-slate-400">
                          <Trophy className="w-7 h-7" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-amber-700 dark:text-amber-300 truncate">
                        {latestWinner.prizeName}
                      </div>
                      <div className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white leading-tight truncate mt-0.5">
                        {latestWinner.winnerName}
                        {latestWinner.nickname ? ` (${latestWinner.nickname})` : ''}
                      </div>
                      <div className="text-xs text-slate-600 dark:text-slate-300 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          {latestWinner.employeeId}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{latestWinner.department}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-bold text-slate-900 dark:text-amber-300">
                          {latestWinner.tableNumber}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Live Countdown Display (shown clearly when running) */}
                  {isCountdownActiveForLatest && (
                    <div
                      className={`mb-4 rounded-xl p-4 text-center border ${
                        claimSecondsLeft <= 10
                          ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-700'
                          : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div
                        className={`text-xs font-bold mb-1 ${
                          claimSecondsLeft <= 10
                            ? 'text-rose-700 dark:text-rose-300'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {claimSecondsLeft === 0
                          ? t('หมดเวลา 60 วินาทีแล้ว', "Time's Up (0s)")
                          : t('กำลังนับถอยหลังแสดงบนจอ LIVE', 'Countdown Live on Stage Screen')}
                      </div>
                      <div
                        className={`text-5xl font-black font-mono tabular-nums tracking-tight ${
                          claimSecondsLeft <= 10
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {String(claimSecondsLeft).padStart(2, '0')}
                        <span className="text-base font-bold ml-1.5 text-slate-500 dark:text-slate-400">
                          {t('วินาที', 'sec')}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Countdown & Forfeit Buttons */}
                  <div className="space-y-2.5">
                    {isCountdownActiveForLatest ? (
                      <button
                        type="button"
                        onClick={handleStopCountdown}
                        className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-slate-900 dark:bg-white hover:bg-slate-800 dark:hover:bg-slate-100 text-white dark:text-slate-950 font-extrabold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
                      >
                        <Square className="w-4 h-4 fill-current shrink-0" />
                        <span>{t('หยุดเวลาถอยหลัง (มารับรางวัลแล้ว)', 'Stop Countdown (Claimed)')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleStartCountdown}
                        className="w-full min-h-[52px] px-4 py-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-extrabold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
                      >
                        <Play className="w-4 h-4 fill-current shrink-0" />
                        <span>{t('เริ่มจับเวลาถอยหลัง 60 วินาที', 'Start 60s Claim Countdown')}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isForfeiting}
                      onClick={requestForfeitLatest}
                      className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-800 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer disabled:opacity-50"
                    >
                      <RotateCw className={`w-4 h-4 shrink-0 ${isForfeiting ? 'animate-spin' : ''}`} />
                      <span>{t('สละสิทธิ์ & เปิดปุ่มผู้บริหารจับใหม่', 'Forfeit & Unlock VIP Re-Draw')}</span>
                    </button>
                  </div>
                </>
              ) : (
                <div className="py-8 text-center">
                  <Timer className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                    {t('ยังไม่มีผู้ได้รับรางวัลในขณะนี้', 'No winner drawn yet')}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    {t(
                      'เมื่อผู้บริหารกดสุ่ม ชื่อผู้โชคดีและปุ่มจับเวลาจะแสดงที่นี่ทันที',
                      'Winner details and the 60s countdown controls will appear here automatically.'
                    )}
                  </p>
                </div>
              )}
            </section>
          </div>

          {/* RIGHT / SECOND COLUMN: CLEAN PRIZE PICKER */}
          <section className="lg:col-span-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                {t('3. เลือกของรางวัล', '3. Select Prize')}
              </h2>

              {/* Clean Segmented Filter */}
              <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    soundFX.playClick();
                    setPrizeFilter('available');
                  }}
                  className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-semibold transition whitespace-nowrap cursor-pointer ${
                    prizeFilter === 'available'
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {t(`คงเหลือ (${availablePrizes.length})`, `Left (${availablePrizes.length})`)}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    soundFX.playClick();
                    setPrizeFilter('all');
                  }}
                  className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-semibold transition whitespace-nowrap cursor-pointer ${
                    prizeFilter === 'all'
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {t(`ทั้งหมด (${prizes.length})`, `All (${prizes.length})`)}
                </button>
              </div>
            </div>

            {visiblePrizes.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                {t('ของรางวัลแจกครบทุกรายการแล้ว', 'All prizes have been awarded')}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[28rem] lg:max-h-[36rem] overflow-y-auto -mx-1 px-1">
                {visiblePrizes.map((prize) => {
                  const rem = getTrueRemaining(prize);
                  const isSelected = activePrize?.id === prize.id;
                  const isDepleted = rem <= 0;
                  const hasImg = Boolean(prize.imageUrl && !brokenImages[prize.id]);
                  const seqNum = prizes.findIndex((p) => p.id === prize.id) + 1;

                  return (
                    <button
                      key={prize.id}
                      type="button"
                      disabled={isDepleted}
                      onClick={() => handleSelectPrize(prize)}
                      className={`w-full min-h-[64px] py-3 px-2.5 rounded-xl flex items-center gap-3 text-left transition ${
                        isSelected
                          ? 'bg-amber-50 dark:bg-amber-950/40 ring-1 ring-amber-400/70'
                          : isDepleted
                          ? 'opacity-45 cursor-not-allowed'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer active:scale-[0.99]'
                      }`}
                    >
                      <div className="w-12 h-12 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                        {hasImg ? (
                          <img
                            src={prize.imageUrl}
                            alt={prize.name}
                            className="w-full h-full object-contain p-0.5"
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenImages((prev) => ({ ...prev, [prize.id]: true }))
                            }
                          />
                        ) : (
                          <Gift className="w-5 h-5 text-slate-400 dark:text-slate-500" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-bold text-slate-900 dark:text-white truncate flex items-center gap-1.5">
                          <span className="text-[11px] font-mono font-bold text-slate-400 dark:text-slate-500 shrink-0">
                            #{seqNum}
                          </span>
                          <span className="truncate">{prize.name}</span>
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {prize.tier}
                          {prize.sponsor ? ` · ${prize.sponsor}` : ''}
                        </div>
                      </div>

                      <div className="text-right shrink-0 flex items-center gap-2">
                        <div className="text-xs font-mono tabular-nums font-bold">
                          {isDepleted ? (
                            <span className="text-slate-400 dark:text-slate-500">
                              {t('หมดแล้ว', 'Done')}
                            </span>
                          ) : (
                            <span className="text-slate-800 dark:text-slate-200">
                              {rem}/{prize.quantity}
                            </span>
                          )}
                        </div>
                        {isSelected && (
                          <div className="w-6 h-6 rounded-full bg-amber-500 text-white flex items-center justify-center shrink-0">
                            <Check className="w-3.5 h-3.5" />
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Auto Timeout Alert Modal when 60s countdown reaches 0 */}
      {expiredWinnerPrompt && (
        <div
          className="fixed inset-0 z-[95] bg-slate-950/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-2xl">
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mb-4 sm:hidden" />
            <div className="flex items-start gap-3 mb-4">
              <div className="w-11 h-11 rounded-xl bg-rose-100 dark:bg-rose-950 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  {t('หมดเวลา 60 วินาทีแล้ว!', "60-Second Timer Expired!")}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  {t(
                    `ผู้โชคดี "${expiredWinnerPrompt.winnerName}" (${expiredWinnerPrompt.employeeId}) ยังไม่แสดงตัวรับรางวัล "${expiredWinnerPrompt.prizeName}"`,
                    `"${expiredWinnerPrompt.winnerName}" (${expiredWinnerPrompt.employeeId}) has not claimed "${expiredWinnerPrompt.prizeName}".`
                  )}
                </p>
              </div>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                disabled={isForfeiting}
                onClick={() => executeForfeit(expiredWinnerPrompt)}
                className="w-full min-h-[50px] px-4 py-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-sm flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer disabled:opacity-50"
              >
                <RotateCw className={`w-4 h-4 ${isForfeiting ? 'animate-spin' : ''}`} />
                <span>{t('ตัดสิทธิ์ & ปลดล็อคปุ่มผู้บริหารจับใหม่', 'Forfeit & Unlock VIP Re-Draw')}</span>
              </button>
              <button
                type="button"
                onClick={handleStopCountdown}
                className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 font-bold text-xs sm:text-sm transition cursor-pointer"
              >
                {t('ปิด (ผู้โชคดีมารับรางวัลแล้ว)', 'Dismiss (Winner Claimed)')}
              </button>
            </div>
          </div>
        </div>
      )}

      <PartyDialogModal
        dialog={dialog}
        onClose={() => setDialog((prev) => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
};
