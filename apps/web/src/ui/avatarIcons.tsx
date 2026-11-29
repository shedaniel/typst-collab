import type { ReactNode } from "react";

/* Hand-drawn 32x32 glyphs, drawn on top of a disc in the identity colour.
   F = paper, D = ink, W = warm accent. Each is deliberately a silhouette you can tell apart at 20px. */
const F = "#fffbf0";
const D = "rgba(22,24,36,0.82)";
const Dsoft = "rgba(22,24,36,0.18)";
const W = "#ffc95a";

const eyes = (y = 16, dx = 3.6, r = 1.25) => (
  <>
    <circle cx={16 - dx} cy={y} r={r} fill={D} />
    <circle cx={16 + dx} cy={y} r={r} fill={D} />
  </>
);

export const AVATAR_GLYPHS: Record<string, ReactNode> = {
  otter: (
    <>
      <circle cx="8.6" cy="9.4" r="2.6" fill={F} />
      <circle cx="23.4" cy="9.4" r="2.6" fill={F} />
      <circle cx="16" cy="17" r="9.6" fill={F} />
      <ellipse cx="16" cy="21" rx="5.6" ry="4" fill={Dsoft} />
      <ellipse cx="16" cy="19.2" rx="2" ry="1.4" fill={D} />
      {eyes(15.2, 4.6)}
      <path d="M9 22l-3.5-.6M9 23.6l-3.2 1.4M23 22l3.5-.6M23 23.6l3.2 1.4" stroke={D} strokeWidth=".9" strokeLinecap="round" />
    </>
  ),
  fox: (
    <>
      <path d="M5.5 5.5l7 5.6h7l7-5.6.8 12.6c0 5.2-5.4 8.6-11.3 9.6C10.100 26.700 4.700 23.300 4.700 18.100z" fill={W} />
      <path d="M8.200 11.400l3.600 3.200-3.800 2zM23.800 11.400l-3.600 3.200 3.800 2z" fill={D} opacity=".35" />
      <path d="M16 27.700C10.200 26.700 5.800 23.800 5.600 19.500 9 21 12 21.200 16 21.200s7-.2 10.400-1.700c-.2 4.300-4.600 7.200-10.400 8.200z" fill={F} />
      <ellipse cx="16" cy="24.400" rx="1.800" ry="1.300" fill={D} />
      <path d="M10.800 16.200l2.600 1M21.200 16.200l-2.600 1" stroke={D} strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
  owl: (
    <>
      <path d="M6.500 6l5 4h9l5-4v11c0 6-4.600 10-9.500 10S6.500 23 6.500 17z" fill={F} />
      <circle cx="11.500" cy="15" r="4.300" fill={Dsoft} />
      <circle cx="20.500" cy="15" r="4.300" fill={Dsoft} />
      <circle cx="11.500" cy="15" r="2.700" fill={F} />
      <circle cx="20.500" cy="15" r="2.700" fill={F} />
      <circle cx="11.800" cy="15.200" r="1.400" fill={D} />
      <circle cx="20.200" cy="15.200" r="1.400" fill={D} />
      <path d="M14.200 18.600h3.600L16 22z" fill={W} />
      <path d="M11 24.500l1.800 1.800M16 25.600v2M21 24.500l-1.800 1.800" stroke={Dsoft} strokeWidth="1.200" strokeLinecap="round" />
    </>
  ),
  panda: (
    <>
      <circle cx="8.200" cy="9" r="3.400" fill={D} />
      <circle cx="23.800" cy="9" r="3.400" fill={D} />
      <circle cx="16" cy="17" r="10" fill={F} />
      <ellipse cx="11.600" cy="15.600" rx="2.800" ry="3.600" fill={D} transform="rotate(20 11.600 15.600)" />
      <ellipse cx="20.400" cy="15.600" rx="2.800" ry="3.600" fill={D} transform="rotate(-20 20.400 15.600)" />
      <circle cx="12" cy="15.400" r="1" fill={F} />
      <circle cx="20" cy="15.400" r="1" fill={F} />
      <ellipse cx="16" cy="20.200" rx="2" ry="1.400" fill={D} />
      <path d="M13.800 22.500q2.200 1.700 4.400 0" stroke={D} strokeWidth="1" strokeLinecap="round" fill="none" />
    </>
  ),
  koala: (
    <>
      <circle cx="6.800" cy="11" r="4.800" fill={F} />
      <circle cx="25.200" cy="11" r="4.800" fill={F} />
      <circle cx="6.800" cy="11" r="2.600" fill={Dsoft} />
      <circle cx="25.200" cy="11" r="2.600" fill={Dsoft} />
      <ellipse cx="16" cy="17.500" rx="9.200" ry="9.800" fill={F} />
      <ellipse cx="16" cy="18.200" rx="2.800" ry="3.800" fill={D} />
      {eyes(14.800, 5.200, 1.1)}
    </>
  ),
  penguin: (
    <>
      <ellipse cx="16" cy="17" rx="9.600" ry="11.400" fill={D} />
      <path d="M16 11.500c-4.400 0-6.400 3.300-6.400 7.700 0 4.600 2.400 7.800 6.400 7.800s6.400-3.200 6.400-7.800c0-4.400-2-7.700-6.400-7.700z" fill={F} />
      <circle cx="13" cy="13.800" r="3" fill={F} />
      <circle cx="19" cy="13.800" r="3" fill={F} />
      <circle cx="13.300" cy="14" r="1.150" fill={D} />
      <circle cx="18.700" cy="14" r="1.150" fill={D} />
      <path d="M14 16.800h4l-2 2.800z" fill={W} />
    </>
  ),
  frog: (
    <>
      <ellipse cx="16" cy="19" rx="11.400" ry="8" fill={F} />
      <circle cx="9.800" cy="11.800" r="4.600" fill={F} />
      <circle cx="22.200" cy="11.800" r="4.600" fill={F} />
      <circle cx="9.800" cy="11.800" r="2.200" fill={D} />
      <circle cx="22.200" cy="11.800" r="2.200" fill={D} />
      <path d="M8 21q8 5.500 16 0" stroke={D} strokeWidth="1.300" strokeLinecap="round" fill="none" />
      <circle cx="14.400" cy="17.400" r=".8" fill={D} />
      <circle cx="17.600" cy="17.400" r=".8" fill={D} />
    </>
  ),
  cat: (
    <>
      <path d="M5.800 4.800l7 5.200h6.400l7-5.200 .6 13.200c0 5.400-4.800 9.200-10.800 9.200S5.200 23.400 5.200 18z" fill={F} />
      <path d="M8.400 9.200l3 2.400-3.200 1.600zM23.600 9.200l-3 2.400 3.200 1.600z" fill={Dsoft} />
      <ellipse cx="11.600" cy="16" rx="1.100" ry="1.800" fill={D} />
      <ellipse cx="20.400" cy="16" rx="1.100" ry="1.800" fill={D} />
      <path d="M14.600 19.400h2.800L16 21z" fill={W} />
      <path d="M16 21v1.200q-1.400 1.200-2.600.4M16 22.200q1.400 1.200 2.600.4M9 21.400l-4-.8M9 23l-3.800 1.400M23 21.400l4-.8M23 23l3.800 1.400" stroke={D} strokeWidth=".9" strokeLinecap="round" fill="none" />
    </>
  ),
  dog: (
    <>
      <ellipse cx="7" cy="15" rx="3.400" ry="7" fill={D} opacity=".38" transform="rotate(14 7 15)" />
      <ellipse cx="25" cy="15" rx="3.400" ry="7" fill={D} opacity=".38" transform="rotate(-14 25 15)" />
      <ellipse cx="16" cy="16.500" rx="8.200" ry="9.600" fill={F} />
      <ellipse cx="16" cy="21.400" rx="5" ry="3.800" fill={Dsoft} />
      <ellipse cx="16" cy="19.200" rx="2.300" ry="1.600" fill={D} />
      <path d="M16 20.800v2.200" stroke={D} strokeWidth="1" strokeLinecap="round" />
      <path d="M14.200 23.600q1.800 1.200 3.600 0v2.600q-1.800 1-3.600 0z" fill="#ff8f8f" />
      {eyes(14, 3.800)}
    </>
  ),
  rabbit: (
    <>
      <ellipse cx="11.400" cy="8.600" rx="3" ry="7.200" fill={F} transform="rotate(-8 11.400 8.600)" />
      <ellipse cx="20.600" cy="8.600" rx="3" ry="7.200" fill={F} transform="rotate(8 20.600 8.600)" />
      <ellipse cx="11.400" cy="8.800" rx="1.300" ry="5" fill="#ffb3b3" transform="rotate(-8 11.400 8.800)" />
      <ellipse cx="20.600" cy="8.800" rx="1.300" ry="5" fill="#ffb3b3" transform="rotate(8 20.600 8.800)" />
      <circle cx="16" cy="20" r="8.400" fill={F} />
      {eyes(18.600, 3.800, 1.2)}
      <path d="M14.800 21.400h2.400L16 22.600z" fill="#ff8f8f" />
      <path d="M16 22.600v1.200q-1.200 1-2.200.2M16 23.800q1.200 1 2.200.2" stroke={D} strokeWidth=".8" strokeLinecap="round" fill="none" />
    </>
  ),
  tiger: (
    <>
      <circle cx="7.800" cy="9" r="3" fill={W} />
      <circle cx="24.200" cy="9" r="3" fill={W} />
      <circle cx="16" cy="17" r="10" fill={W} />
      <path d="M16 8.200v4.400M12.200 9.400l1 3.600M19.800 9.400l-1 3.600M6.600 15.400l3.600.8M6.800 19.200l3.400-.6M25.400 15.400l-3.600.8M25.200 19.200l-3.400-.6" stroke={D} strokeWidth="1.500" strokeLinecap="round" />
      <ellipse cx="16" cy="21.200" rx="5.200" ry="3.800" fill={F} />
      <path d="M14.400 19.200h3.200L16 21z" fill={D} />
      {eyes(15.200, 4, 1.2)}
    </>
  ),
  whale: (
    <>
      <path d="M3.600 19.500C3.600 12.700 9.200 10.400 14.800 10.400c5.400 0 9.200 3 10.200 7.200 1.200-1.800 2.200-3.200 3.900-4.100.4 4.700-1 7.800-3.600 9.700C22.500 25.300 18.700 26 14.800 26 8.500 26 3.600 24 3.600 19.500z" fill={F} />
      <path d="M5.200 21.200c4 1.800 11 1.900 17.800-.8" stroke={Dsoft} strokeWidth="1.400" fill="none" strokeLinecap="round" />
      <circle cx="9.200" cy="17" r="1.200" fill={D} />
      <path d="M13.200 8.400c0-2 1.200-3 1.200-3m0 3c0-2 1.600-3 1.600-3" stroke={F} strokeWidth="1.300" strokeLinecap="round" fill="none" opacity=".85" />
    </>
  ),
  dolphin: (
    <>
      <path d="M3.800 23.200c4.400 1 9.200-.2 12.200-3.400 2.600-2.800 3.400-6.400 2.800-9.600 3.600.2 6.400-1.200 8.600-3.600.4 5.400-1.400 9.400-5 12.600 1.800 1 3.600.8 5.200-.4-.8 3-3.200 5-6.600 4.800-1.800-.1-3.400-.9-4.600-2.100-3.200 2.800-7.800 3.500-11.800 1.800z" fill={F} />
      <path d="M3.800 23.200c-1-.9-1.500-1.900-1.800-3 1.800.4 3.200.5 4.600.1z" fill={F} />
      <path d="M17.400 8.400l-1.200-3.200 4 2z" fill={F} />
      <circle cx="12.400" cy="19.400" r="1" fill={D} />
    </>
  ),
  octopus: (
    <>
      <path d="M6 15.500C6 9.800 10.400 5.800 16 5.800s10 4 10 9.700c0 2.600-.6 4.200-1.800 5.800-.6.800-1.500 2.800-1.100 4.600-1.600.2-2.800-.4-3.200-1.600-.4 1.400-1.600 2.200-3 2.200s-2.600-.8-3-2.200c-.4 1.200-1.600 1.800-3.200 1.600.4-1.800-.5-3.800-1.100-4.600C6.600 19.700 6 18.100 6 15.500z" fill={F} />
      <circle cx="12.200" cy="14.200" r="1.700" fill={D} />
      <circle cx="19.800" cy="14.200" r="1.700" fill={D} />
      <circle cx="12.600" cy="13.700" r=".5" fill={F} />
      <circle cx="20.200" cy="13.700" r=".5" fill={F} />
      <circle cx="10" cy="19" r=".9" fill={Dsoft} />
      <circle cx="22" cy="19" r=".9" fill={Dsoft} />
    </>
  ),
  bee: (
    <>
      <ellipse cx="10.600" cy="8.800" rx="4.200" ry="5.800" fill={F} opacity=".85" transform="rotate(-28 10.600 8.800)" />
      <ellipse cx="21.400" cy="8.800" rx="4.200" ry="5.800" fill={F} opacity=".85" transform="rotate(28 21.400 8.800)" />
      <ellipse cx="16" cy="18.400" rx="8" ry="9" fill={W} />
      <path d="M8.400 16.400q7.600 2.400 15.200 0v2.800q-7.600 2.400-15.200 0zM9.400 22.400q6.600 2.200 13.200 0l-.9 1.800q-5.700 2-11.400 0z" fill={D} />
      <path d="M13.200 9.800l-1.800-2.800M18.800 9.800l1.800-2.800" stroke={D} strokeWidth="1" strokeLinecap="round" />
      <circle cx="13.400" cy="13.400" r="1.100" fill={D} />
      <circle cx="18.600" cy="13.400" r="1.100" fill={D} />
    </>
  ),
  butterfly: (
    <>
      <path d="M15 14C13 6.400 6 4.800 4.800 8.400c-1 3.200 1.600 6.400 5.400 6.600z" fill={F} />
      <path d="M17 14c2-7.600 9-9.200 10.200-5.600 1 3.200-1.600 6.400-5.400 6.600z" fill={F} />
      <path d="M15 16.400c-3.600-.2-8.200 1.600-7.200 5.600.8 3.200 5.400 3 7.200-1.800z" fill={F} opacity=".85" />
      <path d="M17 16.400c3.600-.2 8.200 1.600 7.200 5.600-.8 3.200-5.400 3-7.200-1.800z" fill={F} opacity=".85" />
      <circle cx="8.800" cy="9.800" r="1.600" fill={Dsoft} />
      <circle cx="23.200" cy="9.800" r="1.600" fill={Dsoft} />
      <rect x="14.800" y="9" width="2.400" height="15" rx="1.200" fill={D} />
      <path d="M15.400 9C14.800 6.600 13.400 5.400 12.200 5.200M16.600 9C17.200 6.600 18.600 5.400 19.800 5.200" stroke={D} strokeWidth="1" strokeLinecap="round" fill="none" />
    </>
  ),
  turtle: (
    <>
      <path d="M22 22.400l2.400 3.200h-3.800l-1.400-2.200zM9.400 22.400l-2.400 3.200h3.800l1.400-2.200z" fill={F} opacity=".8" />
      <path d="M4.800 22.200C4.800 14.600 9.600 9 15.600 9S26.400 14.600 26.400 22.200z" fill={F} />
      <path d="M10 22.200l1.800-6 3.800-1.800 3.800 1.800 1.800 6M15.600 14.400V9.400M11.800 16.200L7.400 14.600M19.400 16.200l4.400-1.600" stroke={Dsoft} strokeWidth="1.300" strokeLinejoin="round" fill="none" />
      <circle cx="27.600" cy="18" r="3.200" fill={F} />
      <circle cx="28.400" cy="17.200" r=".9" fill={D} />
      <path d="M26.400 22.200l-1.800-.8" stroke={F} strokeWidth="2.400" strokeLinecap="round" />
    </>
  ),
  hedgehog: (
    <>
      <path d="M3.600 22C2.800 12.600 8.200 5.800 15.600 5.800c4.200 0 6.800 1.600 8.200 4.400l2-1.600-.4 3.200 2.400.4-1.800 2.200 1.600 1.800-2.400.8.800 2.400H24c-1.400 3-6 4.600-9.400 4.600z" fill={D} opacity=".72" />
      <path d="M5.400 12l2.800 2.400M8.600 8.400l2 3M13 6.600l.8 3.400M18 6.600l-.8 3.400M21.600 8l-1.600 3M24 11.400l-2.800 1.800" stroke={F} strokeWidth="1.100" strokeLinecap="round" opacity=".55" />
      <path d="M26.600 21.800c-2.200 3.200-6 4.200-12 4.200-4.600 0-8-1.400-9-3.800 3.600-.8 6.600-3.600 9-3.600 3.800 0 5.800-1 8-4.400 1.400 1.200 3.800 3 4 7.600z" fill={F} />
      <circle cx="26.400" cy="21.600" r="1.500" fill={D} />
      <circle cx="21.400" cy="18.600" r="1.100" fill={D} />
    </>
  ),
  deer: (
    <>
      <path d="M10.400 9.600C8.800 7.600 7.200 6 4.800 5.400M9 7.800L9.400 4M22 9.600c1.600-2 3.200-3.600 5.600-4.200M23.400 7.800L23 4M13 9.200c-.8-2-1.400-3.600-3.400-5M19 9.200c.8-2 1.400-3.600 3.400-5" stroke={F} strokeWidth="1.500" strokeLinecap="round" fill="none" />
      <ellipse cx="7.600" cy="13.400" rx="3.600" ry="2" fill={F} transform="rotate(-24 7.600 13.400)" />
      <ellipse cx="24.400" cy="13.400" rx="3.600" ry="2" fill={F} transform="rotate(24 24.400 13.400)" />
      <path d="M8.600 11.400c2-1 4.400-1.600 7.400-1.600s5.400.6 7.400 1.600c.4 6-2.200 10.600-5 14.400-.8 1-1.600 1.600-2.400 1.600s-1.600-.6-2.400-1.600c-2.800-3.800-5.400-8.400-5-14.400z" fill={F} />
      <ellipse cx="16" cy="25.600" rx="1.800" ry="1.300" fill={D} />
      {eyes(15.600, 4, 1.15)}
    </>
  ),
  lion: (
    <>
      {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
        <circle key={a} cx={16 + 10.200 * Math.cos((a * Math.PI) / 180)} cy={16.500 + 10.200 * Math.sin((a * Math.PI) / 180)} r="4.600" fill={W} />
      ))}
      <circle cx="16" cy="16.500" r="10" fill={W} />
      <circle cx="16" cy="17.500" r="7.200" fill={F} />
      <ellipse cx="16" cy="21" rx="3.600" ry="2.600" fill={Dsoft} />
      <path d="M14.200 18.600h3.600L16 20.400z" fill={D} />
      {eyes(15.600, 3.200, 1.1)}
    </>
  ),
  bear: (
    <>
      <circle cx="8" cy="9.200" r="3.600" fill={F} />
      <circle cx="24" cy="9.200" r="3.600" fill={F} />
      <circle cx="8" cy="9.200" r="1.800" fill={Dsoft} />
      <circle cx="24" cy="9.200" r="1.800" fill={Dsoft} />
      <circle cx="16" cy="17.400" r="10" fill={F} />
      <ellipse cx="16" cy="21.200" rx="4.600" ry="3.600" fill={Dsoft} />
      <ellipse cx="16" cy="19.600" rx="2" ry="1.400" fill={D} />
      <path d="M16 21v1.800" stroke={D} strokeWidth="1" strokeLinecap="round" />
      {eyes(14.600, 4.200, 1.2)}
    </>
  ),
  crab: (
    <>
      <path d="M8 22.600l-3 3.200M11.400 24l-2 3.600M24 22.600l3 3.200M20.600 24l2 3.600" stroke={F} strokeWidth="1.600" strokeLinecap="round" />
      <path d="M9.400 17.200L6 11.600M22.600 17.200L26 11.600" stroke={F} strokeWidth="1.800" strokeLinecap="round" />
      <path d="M2.800 6.400c1.600-1.200 4.600-1 5.800 1 .6 1 .6 2 .2 3-.4-.6-1-1-1.800-1.100-.6.600-1.800 1.600-3 1.600C2.300 10.400 1.600 8 2.800 6.400z" fill={F} transform="translate(2 1)" />
      <path d="M29.200 6.400c-1.600-1.200-4.600-1-5.800 1-.6 1-.6 2-.2 3 .4-.6 1-1 1.800-1.100.6.600 1.800 1.600 3 1.600 1.500 0 2.200-2.400 1.200-4z" fill={F} transform="translate(-2 1)" />
      <ellipse cx="16" cy="19.400" rx="9" ry="6" fill={F} />
      <path d="M12.800 14.400v-3.200M19.200 14.400v-3.200" stroke={F} strokeWidth="1.400" strokeLinecap="round" />
      <circle cx="12.800" cy="10.800" r="1.700" fill={F} />
      <circle cx="19.200" cy="10.800" r="1.700" fill={F} />
      <circle cx="12.800" cy="10.800" r=".8" fill={D} />
      <circle cx="19.200" cy="10.800" r=".8" fill={D} />
      <path d="M13 20.400q3 2 6 0" stroke={D} strokeWidth="1.100" strokeLinecap="round" fill="none" />
    </>
  ),
  duck: (
    <>
      <path d="M5 24.800c0-5 4-8 9-8h7c3.400 0 5.600 2 5.600 4.600S23.800 27 17 27c-6.200 0-12-.6-12-2.200z" fill={F} />
      <path d="M17 21.400c2.600.2 4.400-1 5.400-2.400" stroke={Dsoft} strokeWidth="1.200" strokeLinecap="round" fill="none" />
      <circle cx="12.400" cy="12.600" r="6.200" fill={F} />
      <path d="M17.200 11.200c3 0 6.200.6 8.200 2.200-2 1.800-5.600 2.400-8.200 1.800z" fill={W} />
      <circle cx="13.600" cy="11.400" r="1.200" fill={D} />
    </>
  ),
  llama: (
    <>
      <path d="M11.400 10.400L9.800 3.600M20.600 10.400l1.600-6.800" stroke={F} strokeWidth="2.600" strokeLinecap="round" />
      <path d="M9.800 18c0-5 2-8 6.200-8s6.200 3 6.200 8c0 3-.8 5-1.400 7.400-.4 1.600-2 2.400-4.800 2.400s-4.400-.8-4.800-2.400C10.600 23 9.800 21 9.800 18z" fill={F} />
      <circle cx="16" cy="9.600" r="3.600" fill={F} />
      <circle cx="12.600" cy="10.600" r="2.600" fill={F} />
      <circle cx="19.400" cy="10.600" r="2.600" fill={F} />
      <ellipse cx="16" cy="23.200" rx="3.600" ry="2.800" fill={Dsoft} />
      <ellipse cx="16" cy="22" rx="1.200" ry=".8" fill={D} />
      {eyes(16.400, 3.200, 1.1)}
    </>
  ),
  robot: (
    <>
      <path d="M16 4.600v3.400" stroke={F} strokeWidth="1.600" strokeLinecap="round" />
      <circle cx="16" cy="4.200" r="2" fill={W} />
      <rect x="6.400" y="8" width="19.200" height="16.400" rx="4.600" fill={F} />
      <rect x="3.600" y="13.600" width="2.600" height="5.200" rx="1.200" fill={F} />
      <rect x="25.800" y="13.600" width="2.600" height="5.200" rx="1.200" fill={F} />
      <rect x="9.600" y="12" width="12.800" height="6.200" rx="3.100" fill={D} />
      <circle cx="13.200" cy="15.100" r="1.500" fill={W} />
      <circle cx="18.800" cy="15.100" r="1.500" fill={W} />
      <path d="M11.600 21.200h8.800" stroke={Dsoft} strokeWidth="1.500" strokeLinecap="round" strokeDasharray="1.800 1.800" />
    </>
  ),
};
