/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface BrandLogoProps {
  size?: number;
  className?: string;
}

/**
 * Self-contained inline SVG hexagonal emblem for "مؤسسة ابن رمضان":
 * - Symmetrical faceted brushed metallic-silver/titanium shield frame & obsidian inner plate
 * - Left: geometric metallic-outlined "R" with glowing #00d4ff circuit traces & terminal nodes
 * - Right: sleek curved metallic "D"-shaped arc with glowing #00d4ff circuit traces & nodes
 * - Center diagonal: sharp rising metallic-and-cyan arrow cutting bottom-left → top-right
 *   with a glowing electric-cyan energy core orb in the center
 * - Subtle dark metallic accent triangles filling the upper & lower negative spaces
 */
export default function BrandLogo({ size = 84, className }: BrandLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 160 160"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`brand-logo-svg ${className || ''}`}
      role="img"
      aria-label="شعار مؤسسة ابن رمضان"
    >
      <defs>
        {/* Outer brushed metallic-silver/titanium shield gradient */}
        <linearGradient id="brHexOuter" x1="16" y1="8" x2="144" y2="152" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f8fafc" />
          <stop offset="22%" stopColor="#b7c4d3" />
          <stop offset="48%" stopColor="#4f5d70" />
          <stop offset="74%" stopColor="#d7e1ec" />
          <stop offset="100%" stopColor="#64748b" />
        </linearGradient>

        {/* Faceted bevel edge tones for crisp machined 3D relief */}
        <linearGradient id="brFacetLight" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.58" />
          <stop offset="100%" stopColor="#cbd5e1" stopOpacity="0.08" />
        </linearGradient>
        <linearGradient id="brFacetDark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#0f172a" stopOpacity="0.58" />
          <stop offset="100%" stopColor="#020617" stopOpacity="0.78" />
        </linearGradient>

        {/* Inner dark titanium bevel rim */}
        <linearGradient id="brHexBevel" x1="22" y1="18" x2="138" y2="142" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#334155" />
          <stop offset="42%" stopColor="#0f172a" />
          <stop offset="78%" stopColor="#1e293b" />
          <stop offset="100%" stopColor="#475569" />
        </linearGradient>

        {/* Deep obsidian inner plate */}
        <radialGradient id="brObsidianPlate" cx="50%" cy="48%" r="58%">
          <stop offset="0%" stopColor="#10253b" />
          <stop offset="56%" stopColor="#07101c" />
          <stop offset="100%" stopColor="#03070e" />
        </radialGradient>

        {/* Brushed silver letter outline gradient */}
        <linearGradient id="brLetterMetal" x1="26" y1="36" x2="134" y2="124" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f8fafc" />
          <stop offset="35%" stopColor="#cbd5e1" />
          <stop offset="64%" stopColor="#7a899d" />
          <stop offset="100%" stopColor="#e2e8f0" />
        </linearGradient>

        {/* Dark metallic negative-space triangles */}
        <linearGradient id="brAccentTri" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#1e293b" stopOpacity="0.92" />
          <stop offset="100%" stopColor="#0b1220" stopOpacity="0.96" />
        </linearGradient>

        {/* Diagonal rising arrow metallic backing + electric-cyan core */}
        <linearGradient id="brArrowMetal" x1="34" y1="126" x2="126" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#94a3b8" />
          <stop offset="48%" stopColor="#f8fafc" />
          <stop offset="100%" stopColor="#cbd5e1" />
        </linearGradient>
        <linearGradient id="brArrowCyan" x1="34" y1="126" x2="126" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0284c7" />
          <stop offset="42%" stopColor="#00d4ff" />
          <stop offset="80%" stopColor="#7dd3fc" />
          <stop offset="100%" stopColor="#f0fdff" />
        </linearGradient>

        {/* Glowing electric-cyan core orb */}
        <radialGradient id="brOrbAura" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#00d4ff" stopOpacity="0.68" />
          <stop offset="45%" stopColor="#00d4ff" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#00d4ff" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="brOrbCore" cx="44%" cy="40%" r="58%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="30%" stopColor="#9cf4ff" />
          <stop offset="65%" stopColor="#00d4ff" />
          <stop offset="100%" stopColor="#0369a1" />
        </radialGradient>
      </defs>

      {/* --- Symmetrical Hexagonal Outer Shield Frame --- */}
      <polygon
        points="80,6 144,43 144,117 80,154 16,117 16,43"
        fill="url(#brHexOuter)"
      />

      {/* Faceted chamfer bevel polygons around hexagon edges */}
      <polygon points="80,6 144,43 135,48 80,16" fill="url(#brFacetLight)" />
      <polygon points="80,6 16,43 25,48 80,16" fill="url(#brFacetLight)" opacity="0.72" />
      <polygon points="144,43 144,117 135,112 135,48" fill="url(#brFacetDark)" opacity="0.45" />
      <polygon points="16,43 16,117 25,112 25,48" fill="url(#brFacetLight)" opacity="0.28" />
      <polygon points="144,117 80,154 80,144 135,112" fill="url(#brFacetDark)" opacity="0.65" />
      <polygon points="16,117 80,154 80,144 25,112" fill="url(#brFacetDark)" opacity="0.42" />

      {/* Inner dark titanium bevel */}
      <polygon
        points="80,15 136,47.5 136,112.5 80,145 24,112.5 24,47.5"
        fill="url(#brHexBevel)"
      />

      {/* Deep obsidian inner plate */}
      <polygon
        points="80,20.5 131,50 131,110 80,139.5 29,110 29,50"
        fill="url(#brObsidianPlate)"
      />

      {/* Subtle electric-cyan inner shield pinstripe */}
      <polygon
        points="80,24 128,51.8 128,108.2 80,136 32,108.2 32,51.8"
        stroke="#00d4ff"
        strokeOpacity="0.42"
        strokeWidth="1.2"
        fill="none"
      />

      {/* --- Subtle Dark Metallic Geometric Accent Triangles (Balanced Negative Space) --- */}
      <polygon
        points="80,29 98,42 62,42"
        fill="url(#brAccentTri)"
        stroke="#64748b"
        strokeOpacity="0.34"
        strokeWidth="1"
      />
      <polygon
        points="80,131 98,118 62,118"
        fill="url(#brAccentTri)"
        stroke="#64748b"
        strokeOpacity="0.34"
        strokeWidth="1"
      />
      <polygon
        points="35,54 44,49 44,61"
        fill="url(#brAccentTri)"
        stroke="#475569"
        strokeOpacity="0.3"
        strokeWidth="0.9"
      />
      <polygon
        points="125,106 116,111 116,99"
        fill="url(#brAccentTri)"
        stroke="#475569"
        strokeOpacity="0.3"
        strokeWidth="0.9"
      />

      {/* --- Left Side: Bold Geometric Metallic-Outlined "R" with Cyan Circuit Traces --- */}
      <g>
        {/* Outer metallic-outlined hollow geometric R */}
        <path
          d="M41 48 H64.5 C75.5 48 82.5 54.6 82.5 64.5 C82.5 72.5 77.6 78.2 69.8 80.2 L81.8 112 H69 L58.4 81.2 H52.4 V112 H41 V48 Z M52.4 58.2 V71.2 H63.6 C68.4 71.2 71.1 68.7 71.1 64.7 C71.1 60.7 68.4 58.2 63.6 58.2 H52.4 Z"
          fill="#0a1626"
          fillRule="evenodd"
          stroke="url(#brLetterMetal)"
          strokeWidth="2.8"
          strokeLinejoin="round"
        />

        {/* Glowing electric-cyan circuit line traces inside R strokes */}
        <g stroke="#00d4ff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          {/* Vertical pillar trace */}
          <path d="M46.7 54 V102" strokeOpacity="0.92" />
          <path d="M46.7 64 L50 64" strokeOpacity="0.7" />
          <path d="M46.7 84 L50 84" strokeOpacity="0.7" />
          {/* Bowl trace */}
          <path d="M51 53 H64.5 C71.8 53 76.6 57.6 76.6 64.5 C76.6 70.1 73.2 74.2 67.5 75.7" strokeOpacity="0.9" />
          {/* Diagonal leg trace */}
          <path d="M64.2 81.5 L74.2 106.5" strokeOpacity="0.9" />
        </g>

        {/* Tiny electric-cyan terminal nodes inside R */}
        <circle cx="46.7" cy="54" r="2.1" fill="#00d4ff" />
        <circle cx="46.7" cy="102" r="2.1" fill="#7dd3fc" />
        <circle cx="64.5" cy="53" r="1.8" fill="#e0faff" />
        <circle cx="76.5" cy="64.5" r="2" fill="#00d4ff" />
        <circle cx="74.2" cy="106.5" r="2.1" fill="#00d4ff" />
      </g>

      {/* --- Right Side: Sleek Curved Metallic "D"-Shaped Arc with Cyan Circuit Traces --- */}
      <g>
        {/* Metallic-outlined hollow D arc */}
        <path
          d="M90 48 H101.8 C117.5 48 126.5 60.4 126.5 80 C126.5 99.6 117.5 112 101.8 112 H90 V48 Z M101 58.6 V101.4 H102.2 C111 101.4 115.2 93.4 115.2 80 C115.2 66.6 111 58.6 102.2 58.6 H101 Z"
          fill="#0a1626"
          fillRule="evenodd"
          stroke="url(#brLetterMetal)"
          strokeWidth="2.8"
          strokeLinejoin="round"
        />

        {/* Glowing electric-cyan circuit traces inside D arc */}
        <g stroke="#00d4ff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M95.5 54 V106" strokeOpacity="0.88" />
          <path d="M102 53.3 C114.6 53.3 121 63.4 121 80 C121 96.6 114.6 106.7 102 106.7" strokeOpacity="0.92" />
          <path d="M117.5 68 H120.8" strokeOpacity="0.72" />
          <path d="M117.5 92 H120.8" strokeOpacity="0.72" />
        </g>

        {/* Tiny electric-cyan terminal nodes inside D */}
        <circle cx="95.5" cy="54" r="2" fill="#00d4ff" />
        <circle cx="95.5" cy="106" r="2" fill="#7dd3fc" />
        <circle cx="102" cy="53.3" r="1.8" fill="#e0faff" />
        <circle cx="121" cy="80" r="2.2" fill="#00d4ff" />
        <circle cx="102" cy="106.7" r="1.8" fill="#00d4ff" />
      </g>

      {/* --- Center Diagonal: Sharp Rising Metallic-and-Cyan Arrow --- */}
      <g>
        {/* Crisp dark knockout groove so the arrow cleanly separates from R & D */}
        <path
          d="M36 122 L112 48"
          stroke="#03070e"
          strokeWidth="15"
          strokeLinecap="round"
        />
        <polygon
          points="96,42 128,32 117,64 109.5,49.5"
          fill="#03070e"
          stroke="#03070e"
          strokeWidth="5"
          strokeLinejoin="round"
        />

        {/* Metallic outer edge of rising arrow shaft & head */}
        <path
          d="M38 120 L110.5 49.5"
          stroke="url(#brArrowMetal)"
          strokeWidth="10"
          strokeLinecap="round"
        />
        <polygon
          points="98.5,43 126.5,33.5 116,61.5 109.5,49.5"
          fill="url(#brArrowMetal)"
          stroke="#f8fafc"
          strokeWidth="0.6"
          strokeLinejoin="round"
        />

        {/* Electric-cyan luminous core channel along the arrow */}
        <path
          d="M40.5 117.5 L109 50.8"
          stroke="url(#brArrowCyan)"
          strokeWidth="5.2"
          strokeLinecap="round"
        />
        <polygon
          points="103,45 123,37 114.5,57 109.8,49.5"
          fill="url(#brArrowCyan)"
        />
      </g>

      {/* --- Glowing Electric-Cyan Circular Energy Core Orb right in the center --- */}
      <g>
        <circle cx="80" cy="80" r="28" fill="url(#brOrbAura)" />
        {/* Machined dark titanium collar ring around the energy core */}
        <circle cx="80" cy="80" r="14.5" fill="#06101c" stroke="url(#brLetterMetal)" strokeWidth="2.4" />
        {/* Subtle inner cyan circuit ring */}
        <circle cx="80" cy="80" r="11" stroke="#00d4ff" strokeOpacity="0.65" strokeWidth="1.2" fill="none" />
        {/* Glowing electric-cyan core sphere */}
        <circle cx="80" cy="80" r="8.6" fill="url(#brOrbCore)" />
        <circle cx="77.8" cy="77.5" r="2.2" fill="#ffffff" fillOpacity="0.92" />
      </g>
    </svg>
  );
}
