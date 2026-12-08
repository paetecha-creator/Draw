export interface EmployeeRoster {
  id: string; // Employee ID (รหัสพนักงาน)
  fullName: string;
  nickname: string;
  department: string;
  tableNumber: string; // e.g. "โต๊ะ 01 (VIP)", "โต๊ะ 05"
  groupRole?: string; // e.g. "พนักงานทั่วไป", "ผู้บริหาร/กรรมการ", "ทีมงานจัดเลี้ยง"
  phone?: string;
  isBlockedFromDraw?: boolean; // Blocked from lucky draw
}

export interface AttendeeRegistration {
  id: string; // Registration ID
  employeeId: string;
  fullName: string;
  nickname: string;
  department: string;
  tableNumber: string;
  phone: string;
  selfieUrl: string; // Data URL or Image string
  registeredAt: string; // ISO string
  dietaryOrNote?: string;
  groupRole?: string;
  isBlockedFromDraw?: boolean;
}

export interface Prize {
  id: string;
  name: string;
  tier: string; // e.g. "รางวัลที่ 1", "รางวัลใหญ่ (Grand Prize)", "รางวัลพิเศษ"
  quantity: number;
  remaining: number;
  sponsor?: string;
  iconName?: string;
  description?: string;
  color?: string;
  imageUrl?: string; // Attached sample image of the prize
  sortOrder?: number; // Custom draw sequence order configured by Admin
}

export interface LuckyDrawRecord {
  id: string;
  prizeId: string;
  prizeName: string;
  prizeTier: string;
  employeeId: string;
  winnerName: string;
  nickname: string;
  department: string;
  tableNumber: string;
  selfieUrl?: string;
  prizeImageUrl?: string;
  wonAt: string; // ISO string
  round: number;
}

export interface TableMarker {
  tableNumber: string; // e.g. "A1", "โต๊ะ 01"
  x: number; // Percentage 0..100 from left
  y: number; // Percentage 0..100 from top
}

export interface FloorPlanData {
  imageUrl: string;
  markers: TableMarker[];
  updatedAt: string;
}

export interface PartyConfig {
  eventName: string;
  eventSubtitle?: string; // Slogan, theme, or company name
  eventDate: string; // Date and time
  eventVenue: string; // Venue, hotel, ballroom, or room
  eventContact?: string; // Contact or helpdesk info
  ticketTitle?: string; // Custom header on digital ticket pass
  registrationSubtitle?: string; // Subtitle shown on registration screen
  themeColor: string; // Theme color preset
  isRegistrationOpen: boolean;
  blockedGroups: string[]; // List of group names blocked from lucky draw
  autoBlockPreviousWinners: boolean; // Cannot win twice
  isVipTriggerActive: boolean; // Admin unlocks button for Executive
  vipActivePrizeId?: string; // Target prize for VIP draw
  claimCountdownEndAt?: string; // ISO timestamp when 60s claim timer ends (empty = stopped)
  claimCountdownWinnerId?: string; // Winner record ID currently being timed
  claimCountdownPrizeId?: string; // Prize ID for the active countdown round
  hasFloorPlan?: boolean; // Whether Admin has uploaded a banquet table floor plan
  isSimulationMode?: boolean; // Dry-run simulation mode (restores pre-simulation data when turned off)
  simulationStartedAt?: string; // ISO timestamp when simulation mode was activated
  updatedAt?: string; // ISO timestamp updated on config/reset changes
}

export interface SimulationSnapshot {
  startedAt: string;
  savedConfig: {
    isRegistrationOpen: boolean;
    isVipTriggerActive: boolean;
    vipActivePrizeId: string;
    blockedGroups: string[];
    autoBlockPreviousWinners: boolean;
  };
  prizeStates: Array<{
    id: string;
    quantity: number;
    remaining: number;
  }>;
  preSimRegistrationIds: string[];
  preSimWinnerIds: string[];
  preSimBlockedRosterIds: string[];
}
