import type { Config } from 'tailwindcss';
import typography from '@tailwindcss/typography';

// EFY design tokens are mapped directly into the Tailwind theme.
// 设计原则:近黑主色 + 浅灰 surface + pill 形按钮 + DM Sans。
const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'DM Sans',
          'Inter',
          '-apple-system',
          'BlinkMacSystemFont',
          'Helvetica Neue',
          'PingFang SC',
          'Hiragino Sans GB',
          'Microsoft YaHei',
          'Arial',
          'sans-serif',
        ],
      },
      colors: {
        // ----- EFY design token system -----
        primary: {
          DEFAULT: '#0a0a0a',
          soft: '#181e25',
        },
        ink: {
          DEFAULT: '#0a0a0a',
          strong: '#000000',
        },
        charcoal: '#222222',
        slate: '#45515e',
        steel: '#5f5f5f',
        stone: '#8e8e93',
        muted: '#a8aab2',
        surface: {
          DEFAULT: '#f7f8fa',
          soft: '#f2f3f5',
        },
        hairline: {
          DEFAULT: '#e5e7eb',
          soft: '#eaecf0',
        },
        canvas: '#ffffff',
        success: { bg: '#e8ffea', text: '#1ba673' },

        // ----- 品牌色(MiniMax 产品卡专用,EFY 强调色) -----
        coral: '#ff5530',
        magenta: '#ea5ec1',
        purple: '#a855f7',
        cyan: '#3daeff',
        brand: {
          // 强调色,沿用 EFY 原 brand 蓝(badge / link)
          DEFAULT: '#1456f0',
          mid: '#3b82f6',
          deep: '#1d4ed8',
          '700': '#17437d',
          '200': '#bfdbfe',
          // legacy 别名(老组件还在用,后续清理)
          alt: '#3b82f6',
        },

        // ----- 状态色 -----
        danger: '#d45656',

        // ----- legacy 别名,等迁移完 -----
        line: '#e5e7eb',
        'ink-muted': '#5f5f5f',
      },
      borderRadius: {
        xs: '4px',
        sm: '6px',
        md: '8px',
        lg: '12px',
        xl: '16px',
        '2xl': '20px',
        '3xl': '24px',
        hero: '32px',
        // legacy
        card: '16px',
      },
      spacing: {
        xxs: '4px',
        xs: '8px',
        sm: '12px',
        md: '16px',
        lg: '20px',
        xl: '24px',
        xxl: '32px',
        xxxl: '40px',
        'section-sm': '48px',
        section: '64px',
        'section-lg': '80px',
        hero: '96px',
      },
      boxShadow: {
        // 卡片悬停 / focus 用
        soft: '0 1px 2px rgba(0,0,0,0.04), 0 4px 8px rgba(0,0,0,0.04)',
        focus: '0 0 0 3px rgba(20, 86, 240, 0.15)',
      },
    },
  },
  plugins: [typography],
};

export default config;
