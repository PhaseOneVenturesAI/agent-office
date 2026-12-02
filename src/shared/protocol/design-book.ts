/** Design material published onto a public floor before it was opened to the office. */
export interface FloorDesign {
  name: string;
  repo?: string;
  brand: { name?: string; tagline?: string; colors: string[] };
  screens: string[];
}
