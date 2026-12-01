import type { ReactNode } from 'react';

const Svg = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);

export const IconIsland = () => (
  <Svg>
    <path d="M3 17.5c2.2-3.6 5.4-5.4 9-5.4s6.8 1.8 9 5.4" />
    <path d="M12 12V6.2" />
    <path d="M12 6.4c-1.9-1.6-4-1.5-5.6.2M12 6.4c1.9-1.6 4-1.5 5.6.2" />
    <path d="M2.5 20.5c1.6-1 3.2-1 4.8 0s3.200 1 4.700 0 3.200-1 4.800 0 3.100 1 4.700 0" />
  </Svg>
);

export const IconGrid = () => (
  <Svg>
    <path d="M4.5 9.2 12 5.4l7.500 3.800L12 13z" />
    <path d="M4.500 13.400 12 17.200l7.500-3.800" />
    <path d="M8.200 7.300l7.600 3.800M15.800 7.300l-7.600 3.800" />
  </Svg>
);

export const IconFilm = () => (
  <Svg>
    <rect x="3.500" y="6.500" width="12" height="11" rx="2.500" />
    <path d="m15.500 10.500 5-2.500v8l-5-2.500z" />
  </Svg>
);

export const IconBook = () => (
  <Svg>
    <path d="M5 5.500A2.500 2.500 0 0 1 7.500 3H19v15H7.500A2.500 2.500 0 0 0 5 20.500z" />
    <path d="M5 20.500A2.500 2.500 0 0 0 7.500 23H19v-5" />
    <path d="M9 8h6M9 12h4" />
  </Svg>
);

export const IconShop = () => (
  <Svg>
    <path d="M4 9.500 5.500 5h13L20 9.500" />
    <path d="M4 9.500c0 1.700 1.300 2.500 2.700 2.500s2.600-.800 2.600-2.500c0 1.700 1.300 2.500 2.700 2.500s2.700-.800 2.700-2.500c0 1.700 1.200 2.500 2.600 2.500S20 11.200 20 9.500" />
    <path d="M5.500 12v7h13v-7" />
    <path d="M10 19v-4h4v4" />
  </Svg>
);

export const IconHammer = () => (
  <Svg>
    <path d="M13.5 6.5l4 4" />
    <path d="M9 4.500l4.500 2 4 4-2.500 2.500-4-4z" />
    <path d="M11.500 11.500l-7 7.500" />
  </Svg>
);

export const IconUndo = () => (
  <Svg>
    <path d="M8 6.500 4 10.500l4 4" />
    <path d="M4.500 10.500h9a5.500 5.500 0 0 1 0 11H10" />
  </Svg>
);

export const IconRedo = () => (
  <Svg>
    <path d="M16 6.500l4 4-4 4" />
    <path d="M19.500 10.500h-9a5.500 5.500 0 0 0 0 11H14" />
  </Svg>
);

export const IconRotate = () => (
  <Svg>
    <path d="M19.500 12a7.500 7.500 0 1 1-2.400-5.500" />
    <path d="M19.500 4.500v4.500H15" />
  </Svg>
);

export const IconTrash = () => (
  <Svg>
    <path d="M5 7.500h14" />
    <path d="M9.500 7.500V5h5v2.500" />
    <path d="M7 7.500l1 12h8l1-12" />
  </Svg>
);

export const IconHand = () => (
  <Svg>
    <path d="M6 4l11.500 7.500-5 1-2.500 4.500z" />
    <path d="M13.500 14l3.500 5" />
  </Svg>
);

export const IconInfo = () => (
  <Svg>
    <circle cx="12" cy="12" r="8.500" />
    <path d="M12 11v5.500M12 7.600v.100" />
  </Svg>
);

export const IconMail = () => (
  <Svg>
    <rect x="3.500" y="6" width="17" height="12.500" rx="2.200" />
    <path d="m4 7.500 8 6 8-6" />
  </Svg>
);

export const IconCoin = () => (
  <Svg>
    <circle cx="12" cy="12" r="8" />
    <path d="M14.600 9.300c-.500-.900-1.400-1.300-2.600-1.300-1.500 0-2.600.800-2.600 2 0 2.800 5.400 1.300 5.400 4 0 1.200-1.200 2-2.800 2-1.300 0-2.300-.500-2.800-1.500M12 6.500V8M12 16v1.500" />
  </Svg>
);

export const IconPerson = () => (
  <Svg>
    <circle cx="12" cy="8" r="3.6" />
    <path d="M5 19.500c.700-4 3.400-6 7-6s6.300 2 7 6" />
  </Svg>
);

export const IconFloors = () => (
  <Svg>
    <path d="M5 20.500h14v-4.500H5zM7 16v-4.500h10V16" />
    <path d="M12 8.500v-5M9.500 5.800 12 3.300l2.500 2.500" />
  </Svg>
);

export const IconPen = () => (
  <Svg>
    <path d="M5 19l1-4L16.500 4.500l3 3L9 18z" />
    <path d="M14.500 6.500l3 3M5 19h14" />
  </Svg>
);

export const IconMove = () => (
  <Svg>
    <path d="M12 3.500v17M3.500 12h17" />
    <path d="M9.500 6 12 3.500 14.500 6M9.500 18l2.500 2.500 2.500-2.500M6 9.500 3.500 12 6 14.500M18 9.500l2.500 2.500-2.500 2.500" />
  </Svg>
);

export const IconTag = () => (
  <Svg>
    <path d="M4 4.500h7.500l8.500 8.500-7 7-8.500-8.500z" />
    <circle cx="8.300" cy="8.800" r="1.300" />
  </Svg>
);

export const IconX = () => (
  <Svg>
    <path d="M6.500 6.500l11 11M17.500 6.500l-11 11" />
  </Svg>
);
