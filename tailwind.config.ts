import type { Config } from 'tailwindcss';

/**
 * ATLASCO design tokens.
 *
 * A dark performance-apparel system: near-black grounds, a single high-energy
 * red, and a condensed grotesque set in uppercase for anything structural.
 * Colour carries meaning here — red is reserved for price action (discounts,
 * add-to-cart, offer flags) and never used as decoration, so a red thing on
 * the page always means "this costs less" or "this commits you".
 */
const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        /** Page ground and the three surfaces that sit on it. */
        base: '#0B0B0B',
        surface: {
          DEFAULT: '#111111',
          2: '#141414',
          3: '#1A1A1A',
          raised: '#202020',
        },
        ink: {
          DEFAULT: '#E6E6E6',
          bright: '#FFFFFF',
          dim: '#8A8A8A',
          faint: '#5A5A5A',
          /* aliases used by the admin screens */
          soft: '#C9C9C9',
          muted: '#8A8A8A',
        },
        line: {
          DEFAULT: '#2E2E2E',
          soft: '#1F1F1F',
          bright: '#3D3D3D',
          /* alias used by the admin screens */
          strong: '#3D3D3D',
        },
        /** Price action only. */
        red: {
          DEFAULT: '#E10600',
          deep: '#B30500',
          glow: '#FF2A24',
        },
        /**
         * Amber.
         *
         * Already here as the review-star fill, now also the page's second
         * accent. It is deliberately the *only* colour allowed to decorate:
         * red carries price meaning everywhere in this system — discount,
         * add-to-bag, place-order — so using it to draw the eye would make a
         * red thing on the page ambiguous between "this costs less" and
         * "look here". Amber has no such job, so it can take that one.
         */
        star: '#FFA404',
        amber: {
          DEFAULT: '#FFA404',
          deep: '#C77A00',
          glow: '#FFC24D',
        },

        /* ---- Compatibility aliases -------------------------------------
         * The admin and account screens were written against the previous
         * light palette and are not part of this redesign. Mapping their
         * token names onto the dark system lets them inherit the new theme
         * without touching twenty files that work correctly today.
         * ---------------------------------------------------------------- */
        paper: '#0B0B0B',
        forest: { DEFAULT: '#E6E6E6', dark: '#FFFFFF', light: '#8A8A8A' },
        clay: '#FFA404',
        sale: '#E10600',
      },
      fontFamily: {
        /** Everything structural: headings, buttons, prices, labels. */
        display: ['var(--font-condensed)', 'Arial Narrow', 'sans-serif'],
        /** Reading text, form fields, descriptions. */
        sans: ['var(--font-body)', 'system-ui', 'sans-serif'],
      },
      fontSize: {
        /** Display ramp — matches the reference's condensed scale. */
        'd-xs': ['30px', { lineHeight: '1.05', letterSpacing: '-0.025em' }],
        'd-sm': ['40px', { lineHeight: '1.05', letterSpacing: '-0.02em' }],
        'd-md': ['45px', { lineHeight: '1.05', letterSpacing: '-0.025em' }],
        'd-lg': ['64px', { lineHeight: '0.92', letterSpacing: '-0.015em' }],
        'd-xl': ['90px', { lineHeight: '1', letterSpacing: '0.02em' }],
        'd-2xl': ['124px', { lineHeight: '0.88', letterSpacing: '-0.01em' }],
      },
      letterSpacing: {
        label: '0.14em',
        wide2: '0.14em',
        wide3: '0.26em',
      },
      maxWidth: {
        shell: '1600px',
      },
      boxShadow: {
        card: '0 1px 2px rgba(0,0,0,0.5), 0 10px 30px -18px rgba(0,0,0,0.9)',
        lift: '0 18px 50px -20px rgba(0,0,0,0.9)',
        pop: '0 10px 30px -10px rgba(0,0,0,0.8)',
        red: '0 10px 30px -12px rgba(225,6,0,0.6)',
        /**
         * A lit top edge over a deep drop.
         *
         * On a near-black page a shadow alone reads as nothing — there is no
         * lighter ground for it to fall on. The inset highlight is what
         * actually separates a panel from the page; the drop only gives it
         * somewhere to sit.
         */
        glass: 'inset 0 1px 0 rgba(255,255,255,0.07), 0 18px 60px -24px rgba(0,0,0,0.95)',
      },
      /**
       * There were no radius tokens at all, which is why every interior panel
       * defaulted to a hard rectangle while the homepage used ad-hoc values.
       * Three sizes, named for what they wrap, so a card and a panel cannot
       * drift apart by one pixel across files.
       */
      borderRadius: {
        card: '14px',
        panel: '18px',
        pill: '100px',
      },
      backdropBlur: {
        glass: '14px',
      },
      transitionTimingFunction: {
        silk: 'cubic-bezier(0.16,1,0.3,1)',
      },
      keyframes: {
        'fade-up': {
          from: { opacity: '0', transform: 'translateY(14px)' },
          to: { opacity: '1', transform: 'none' },
        },
        'slide-in-right': {
          from: { transform: 'translateX(100%)' },
          to: { transform: 'none' },
        },
        'toast-in': {
          from: { opacity: '0', transform: 'translateY(10px) scale(.97)' },
          to: { opacity: '1', transform: 'none' },
        },
        marquee: {
          from: { transform: 'translateX(0)' },
          to: { transform: 'translateX(-50%)' },
        },
      },
      animation: {
        'fade-up': 'fade-up .6s cubic-bezier(.16,1,.3,1) both',
        'slide-in-right': 'slide-in-right .4s cubic-bezier(.16,1,.3,1) both',
        'toast-in': 'toast-in .3s cubic-bezier(.16,1,.3,1) both',
        marquee: 'marquee 28s linear infinite',
      },
    },
  },
  plugins: [],
};

export default config;
