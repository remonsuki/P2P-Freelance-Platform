
import {
  Code,
  Languages,
  Music,
  Palette,
  Dumbbell,
  UtensilsCrossed,
  Clapperboard,
  Scissors,
  BriefcaseBusiness,
  Sprout,
  Coffee,
  Sparkles
} from 'lucide-react';

export const CATEGORY_THEMES = {
  程式: {
    gradient: 'linear-gradient(135deg, #0f766e, #14b8a6)',
    icon: Code,
    badgeBg: '#ccfbf1',
    badgeColor: '#115e59'
  },
  語言: {
    gradient: 'linear-gradient(135deg, #6d28d9, #a78bfa)',
    icon: Languages,
    badgeBg: '#ede9fe',
    badgeColor: '#6d28d9'
  },
  音樂: {
    gradient: 'linear-gradient(135deg, #be185d, #f472b6)',
    icon: Music,
    badgeBg: '#fce7f3',
    badgeColor: '#9d174d'
  },
  設計: {
    gradient: 'linear-gradient(135deg, #c2410c, #fb923c)',
    icon: Palette,
    badgeBg: '#ffedd5',
    badgeColor: '#9a3412'
  },
  運動: {
    gradient: 'linear-gradient(135deg, #1d4ed8, #38bdf8)',
    icon: Dumbbell,
    badgeBg: '#dbeafe',
    badgeColor: '#1d4ed8'
  },
  飲食: {
    gradient: 'linear-gradient(135deg, #b45309, #f59e0b)',
    icon: UtensilsCrossed,
    badgeBg: '#fef3c7',
    badgeColor: '#92400e'
  },
  影像: {
    gradient: 'linear-gradient(135deg, #3730a3, #818cf8)',
    icon: Clapperboard,
    badgeBg: '#e0e7ff',
    badgeColor: '#3730a3'
  },
  手作: {
    gradient: 'linear-gradient(135deg, #be123c, #fb7185)',
    icon: Scissors,
    badgeBg: '#ffe4e6',
    badgeColor: '#9f1239'
  },
  職場: {
    gradient: 'linear-gradient(135deg, #334155, #64748b)',
    icon: BriefcaseBusiness,
    badgeBg: '#e2e8f0',
    badgeColor: '#334155'
  },
  園藝: {
    gradient: 'linear-gradient(135deg, #166534, #4ade80)',
    icon: Sprout,
    badgeBg: '#dcfce7',
    badgeColor: '#166534'
  },
  生活: {
    gradient: 'linear-gradient(135deg, #0e7490, #22d3ee)',
    icon: Coffee,
    badgeBg: '#cffafe',
    badgeColor: '#155e75'
  },
  綜合: {
    gradient: 'linear-gradient(135deg, #86198f, #e879f9)',
    icon: Sparkles,
    badgeBg: '#fae8ff',
    badgeColor: '#86198f'
  },
  default: {
    gradient: 'linear-gradient(135deg, #475569, #94a3b8)',
    icon: Sparkles,
    badgeBg: '#f1f5f9',
    badgeColor: '#475569'
  }
};

export const getCategoryTheme = category =>
  CATEGORY_THEMES[category] ?? CATEGORY_THEMES.default;
