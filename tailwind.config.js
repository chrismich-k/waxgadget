import forms from '@tailwindcss/forms'

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/**/*.{mjs,js,ts,jsx,tsx}', '.index.html'],
  theme: {
    extend: {}
  },
  plugins: [forms]
}
