import { createTheme, type MantineColorsTuple } from '@mantine/core';

// Graphite neutrals with an indigo accent and box corners.
export const BRAND = {
  dark: '#202325',
  accent: '#2f3e8f',
  accentHover: '#253273',
  cream: '#e6e3dd',
  bg: '#f6f4ef',
} as const;

// Indigo accent; shade 7 is --accent, shade 8 its hover.
const brand: MantineColorsTuple = [
  '#eef0fb',
  '#d7dcf3',
  '#aeb8e6',
  '#8392d8',
  '#5f72cb',
  '#4759b4',
  '#384aa1',
  BRAND.accent,
  BRAND.accentHover,
  '#161e47',
];

// Graphite neutrals; shade 9 is the graphite --dark.
const graphite: MantineColorsTuple = [
  '#f6f4ef',
  '#e6e3dd',
  '#cfcdc8',
  '#a9aaa8',
  '#7a7d80',
  '#565a5d',
  '#43474a',
  '#33383c',
  '#2a2e31',
  BRAND.dark,
];

export const theme = createTheme({
  primaryColor: 'brand',
  primaryShade: 7,
  colors: { brand, graphite },
  black: BRAND.dark,
  fontFamily: "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  headings: { fontFamily: "'Oswald', 'Inter', sans-serif", fontWeight: '500' },
  // Box shape: tight 4px corners, 6px on cards and panels.
  radius: { xs: '2px', sm: '4px', md: '6px', lg: '6px', xl: '8px' },
  defaultRadius: 'sm',
  components: {
    Paper: { defaultProps: { radius: 'md' } },
    Modal: { defaultProps: { radius: 'md' } },
    Badge: { defaultProps: { radius: 'sm' } },
  },
});
