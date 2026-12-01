import './cove-motion.css';

const Gull = () => (
  <svg className="cove-motion__gull" viewBox="0 0 44 22" overflow="visible">
    <g className="cove-motion__wing cove-motion__wing--far">
      <path fill="#79695d" d="M22 14Q18 7 12.5 6.5 7 5.2 2 1.5 5 8 12.6 9.2 17 10.4 20.4 15.2Z" />
      <path fill="#ffedca" d="M21.3 13.6Q17.4 8.5 12.2 7.8 6.2 6.4 2 1.5 7 5.2 12.5 6.5 18 7 21.3 13.6Z" />
    </g>
    <g className="cove-motion__wing cove-motion__wing--near">
      <path fill="#71635c" d="M19.6 14.3Q25.8 11 29.2 7.2 32.4 3.5 41 3.8 35.2 6 31.6 10.1 27.5 14.9 21.6 16Z" />
      <path fill="#fff1d4" d="M20 14Q26.4 9.6 29.2 7.2 32.4 3.5 41 3.8 34 4.6 30.7 8.6 26.3 13 20 15Z" />
    </g>
    <path fill="#79695d" d="m16.3 15.7 3.9-2.7 4.4.3 1.6-1.2 1.5.3 1.3 1-1.9.2-1.9 1.2-4.7 1.1Z" />
  </svg>
);

// The animation plane uses the same aspect ratio and crop as the harbor illustration.
export const CoveMotion = () => (
  <div className="cove-motion" aria-hidden="true">
    <div className="cove-motion__frame">
      <div className="cove-motion__beacon">
        <i className="cove-motion__beam" />
        <i className="cove-motion__lens" />
      </div>
      <div className="cove-motion__flock"><Gull /><Gull /><Gull /></div>
      <svg className="cove-motion__water" viewBox="0 0 210 45" preserveAspectRatio="none">
        <g className="cove-motion__ripple">
          <path d="m65 3 10-.9 27 .4 14 .8-22 .8-14-.5Zm57 .5 7-.7 12 .3-11 .8Z" />
        </g>
        <g className="cove-motion__ripple">
          <path d="m18 13 12-.7 12 .5 18-1.1 23 1-25 1.1-16-.5-10 .5Zm68 .4 16-.9 12 .7-11 .4Z" />
        </g>
        <g className="cove-motion__ripple">
          <path d="m94 27 13-1 15 .4 20-1 29 1.2-25 1.4-18-.5-16 .7Zm81 .1 11-1 14 .5-12 1.2Z" />
        </g>
        <g className="cove-motion__ripple">
          <path d="m35 40 16-1.1 29 .8 11-.3-10 1.6-32-.6-9 .7Z" />
        </g>
      </svg>
    </div>
  </div>
);
