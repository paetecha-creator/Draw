import React, { useEffect } from 'react';
import confetti from 'canvas-confetti';
import {
  Trophy,
  Sparkles,
  Camera,
  CheckCircle2,
  X,
  Gift,
  Clock,
  MapPin,
  BadgeCheck,
} from 'lucide-react';
import { LuckyDrawRecord, PartyConfig } from '../types/party';
import { soundFX } from '../utils/audio';
import { usePreferences } from '../contexts/PreferencesContext';

interface WinnerAlertModalProps {
  isOpen: boolean;
  winner: LuckyDrawRecord | null;
  config: PartyConfig;
  onClose: () => void;
}

export const WinnerAlertModal: React.FC<WinnerAlertModalProps> = ({
  isOpen,
  winner,
  config,
  onClose,
}) => {
  const { t, lang } = usePreferences();

  useEffect(() => {
    if (!isOpen || !winner) return;

    soundFX.playWinnerFanfare();

    // Gentle haptic feedback on supported mobile devices
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([220, 100, 220, 100, 420]);
      } catch {
        // Ignore vibrate restrictions
      }
    }

    // Celebratory multi-burst confetti
    confetti({
      particleCount: 130,
      spread: 85,
      origin: { y: 0.55 },
      colors: ['#fbbf24', '#ec4899', '#06b6d4', '#10b981', '#a855f7'],
    });
    const secondBurst = window.setTimeout(() => {
      confetti({
        particleCount: 80,
        spread: 110,
        origin: { y: 0.35 },
        colors: ['#fbbf24', '#f43f5e', '#38bdf8', '#facc15'],
      });
    }, 350);

    return () => {
      window.clearTimeout(secondBurst);
    };
  }, [isOpen, winner?.id, winner?.wonAt]);

  if (!isOpen || !winner) return null;

  const wonTimeLabel = (() => {
    try {
      return new Date(winner.wonAt).toLocaleString(lang === 'th' ? 'th-TH' : 'en-US', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return winner.wonAt;
    }
  })();

  return (
    <div
      className="fixed inset-0 z-[100] bg-slate-950/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-5 overflow-y-auto animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label={t('แจ้งเตือนผู้ได้รับรางวัล', 'Prize Winner Notification')}
    >
      <div className="relative w-full max-w-md my-auto rounded-3xl bg-gradient-to-b from-amber-50 via-white to-rose-50 dark:from-[#1f0f3d] dark:via-[#140a2b] dark:to-[#1a0b2e] border-2 border-amber-400 shadow-2xl shadow-amber-500/30 overflow-hidden">
        {/* Shimmering top bar */}
        <div className="h-2 w-full bg-gradient-to-r from-amber-400 via-fuchsia-500 to-cyan-400" />

        {/* Close Button */}
        <button
          type="button"
          onClick={() => {
            soundFX.playClick();
            onClose();
          }}
          className="absolute top-4 right-4 z-20 w-9 h-9 rounded-full bg-black/20 hover:bg-black/35 text-white flex items-center justify-center transition cursor-pointer backdrop-blur-sm"
          aria-label={t('ปิดหน้าต่าง', 'Close')}
        >
          <X className="w-5 h-5" />
        </button>

        {/* Celebratory Header */}
        <div className="bg-gradient-to-r from-fuchsia-600 via-rose-500 to-amber-500 px-5 pt-5 pb-4 text-center text-white relative overflow-hidden">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/20 backdrop-blur-sm text-[11px] font-extrabold tracking-wide mb-2">
            <Sparkles className="w-3.5 h-3.5 text-amber-200" />
            <span>{config.eventName}</span>
          </div>
          <div className="flex items-center justify-center gap-2">
            <Trophy className="w-7 h-7 text-amber-200 shrink-0 drop-shadow" />
            <h2 className="text-2xl sm:text-3xl font-black tracking-tight drop-shadow-sm">
              {t('ยินดีด้วย! คุณได้รับรางวัล', 'YOU WON A PRIZE!')}
            </h2>
          </div>
          <p className="text-xs text-white/95 font-semibold mt-1">
            {t('ระบบสุ่มรางวัลยืนยันสิทธิ์ของคุณเรียบร้อยแล้ว', 'Your prize win has been officially confirmed')}
          </p>
        </div>

        <div className="p-4 sm:p-5 space-y-3.5">
          {/* Prize Card */}
          <div className="rounded-2xl bg-gradient-to-br from-amber-500/15 via-fuchsia-500/10 to-cyan-500/10 dark:from-amber-500/20 dark:via-fuchsia-500/15 dark:to-cyan-500/15 border-2 border-amber-400/70 p-3.5 text-center">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-amber-700 dark:text-amber-300 uppercase tracking-wider mb-1.5">
              <Gift className="w-3.5 h-3.5" />
              <span>{winner.prizeTier}</span>
              <span>·</span>
              <span>{t(`รอบที่ ${winner.round}`, `Round #${winner.round}`)}</span>
            </div>

            {winner.prizeImageUrl && (
              <div className="w-full h-36 sm:h-40 rounded-xl bg-white/90 dark:bg-slate-950/70 border border-amber-300/60 dark:border-amber-500/40 overflow-hidden mb-2.5 flex items-center justify-center p-2">
                <img
                  src={winner.prizeImageUrl}
                  alt={winner.prizeName}
                  className="max-w-full max-h-full object-contain drop-shadow"
                  referrerPolicy="no-referrer"
                />
              </div>
            )}

            <h3 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white leading-tight">
              {winner.prizeName}
            </h3>
          </div>

          {/* Winner Identity Proof Strip */}
          <div className="rounded-2xl bg-white/95 dark:bg-white/5 border border-fuchsia-200/80 dark:border-violet-700/70 p-3 flex items-center gap-3 shadow-sm">
            <div className="w-16 h-16 rounded-xl overflow-hidden border-2 border-amber-400 bg-slate-100 dark:bg-slate-900 shrink-0">
              {winner.selfieUrl ? (
                <img
                  src={winner.selfieUrl}
                  alt={winner.winnerName}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-xs font-bold text-slate-400">
                  WIN
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 text-left">
              <div className="flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                <BadgeCheck className="w-3.5 h-3.5 shrink-0" />
                <span>{t('ผู้โชคดีอย่างเป็นทางการ', 'OFFICIAL WINNER')}</span>
              </div>
              <div className="text-base font-extrabold text-slate-900 dark:text-white truncate">
                {winner.winnerName}
              </div>
              <div className="text-xs text-slate-600 dark:text-purple-200 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                <span className="font-mono font-bold text-fuchsia-700 dark:text-amber-300">
                  ID: {winner.employeeId}
                </span>
                <span>·</span>
                <span className="truncate">{winner.department}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-purple-300/80">
                <span className="inline-flex items-center gap-1 font-bold text-amber-700 dark:text-amber-300">
                  <MapPin className="w-3 h-3" />
                  {winner.tableNumber}
                </span>
                <span className="inline-flex items-center gap-1 font-mono">
                  <Clock className="w-3 h-3" />
                  {wonTimeLabel}
                </span>
              </div>
            </div>
          </div>

          {/* Prominent Screenshot Proof Instruction */}
          <div className="rounded-2xl bg-amber-100/90 dark:bg-amber-500/20 border-2 border-amber-500/80 p-3.5 flex items-start gap-3 text-left">
            <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-md shadow-amber-500/30">
              <Camera className="w-5 h-5" />
            </div>
            <div className="flex-1">
              <div className="text-sm font-black text-amber-950 dark:text-amber-200 leading-snug">
                {t(
                  'กรุณาแคปหน้าจอ (Capture) นี้เก็บไว้เป็นหลักฐาน',
                  'Please Screenshot This Screen as Proof'
                )}
              </div>
              <p className="text-xs font-medium text-amber-900/90 dark:text-amber-100/90 mt-0.5 leading-relaxed">
                {t(
                  'แสดงภาพแคปหน้าจอนี้ต่อเจ้าหน้าที่หรือพิธีกรเมื่อขึ้นรับรางวัลเพื่อยืนยันตัวตน',
                  'Show this captured screen to event staff when claiming your prize on stage.'
                )}
              </p>
            </div>
          </div>

          {/* Acknowledge / Close Button */}
          <button
            type="button"
            onClick={() => {
              soundFX.playClick();
              onClose();
            }}
            className="w-full min-h-[48px] py-3 px-4 rounded-2xl bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 hover:from-emerald-500 hover:to-cyan-500 text-white font-extrabold text-sm shadow-lg shadow-emerald-600/25 flex items-center justify-center gap-2 transition active:scale-[0.98] cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              {t(
                'รับทราบ (เปิดดูหลักฐานอีกครั้งได้ในหน้าบัตรของฉัน)',
                'Got It (Reopen Anytime from My Pass)'
              )}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
