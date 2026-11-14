/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './pages/**/*.{js,jsx}',
    './components/**/*.{js,jsx}',
    './app/**/*.{js,jsx}',
  ],
  theme: {
    extend: {
      colors: {
        surface: '#0b0b0b',
        'surface-card': '#292929',
        'surface-elevated': '#0f0f0f',
        'demo-pink': '#e83a57',
        'demo-chip': '#3a3939',
        'demo-action': '#292929',
        'demo-panel': '#222222',
      },
      fontFamily: {
        sans: ['Noto Sans', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
