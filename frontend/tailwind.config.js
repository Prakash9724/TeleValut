/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        fog: {
          DEFAULT: "var(--tv-fog)",
        },
        sheet: {
          DEFAULT: "var(--tv-sheet)",
        },
        ink: {
          DEFAULT: "var(--tv-ink)",
        },
        slate: {
          DEFAULT: "var(--tv-slate)",
        },
        rule: {
          DEFAULT: "var(--tv-rule)",
        },
        marigold: {
          DEFAULT: "#E3A008", // Used ONLY for active upload / progress
        },
        fault: {
          DEFAULT: "#C0392B", // Used ONLY for errors
        },
      },
      borderRadius: {
        btn: "6px",
        input: "6px",
        panel: "10px",
        thumb: "2px",
      },
      fontFamily: {
        sans: [
          "'Hanken Grotesk'",
          "system-ui",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};

