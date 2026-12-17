/*
  Builds src/scripts/v2/star-glsl.ts: the star's shaders, for WebGL 2.

  The star is `src/shaders/star.slang` of the Skathi shader collection
  (https://github.com/argon-chat/skathi-shader-collections, MIT, Copyright (c)
  2026 Argon Inc.; built against commit 420898d). This script takes that file,
  makes the landing's changes to it (below, each with its reason), compiles it
  to WGSL with the collection's own compiler and translates every entry point
  to GLSL ES 3.00 with naga. The result is checked in, so the site's build
  needs none of this; run it only to take a newer star or change a patch:

    STAR_COLLECTION=<a checkout of the collection, after `bun install`> \
    NAGA=<naga-cli 31 binary> bun tools/star-shaders.ts

  A patch that no longer finds its place stops the script: the collection's
  file changed there, and the patch wants a look.
*/
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const coll = process.env.STAR_COLLECTION, NAGA = process.env.NAGA ?? "naga";
if (!coll) throw new Error("STAR_COLLECTION is not set: see the head of this file");
const { compileGpuShader } = await import(join(coll, "node_modules/@skathi-native/cli/effects/gpu-shader.ts"));
const { resolveCompiler } = await import(join(coll, "node_modules/@skathi-native/cli/effects/redslangc.ts"));

let src = readFileSync(join(coll, "src/shaders/star.slang"), "utf8");
const rep = (a: string | RegExp, b: string) => { const n = src.replace(a, b); if (n === src) throw new Error("patch did not apply: " + a); src = n; };

// --- the landing's changes --------------------------------------------------
rep("    uint eventCount;\n", `    uint eventCount;
    float flow;     // the surface's clock against the star's (12: about the earlier sun's pace)
    float ignite;   // 0 a dark disc, 1 lit; past 1 the flare only brightens
    float halo;     // the far light round the disc
    float red;      // palette: 0 as the shader's, 0.7 the owner's choice
    uint skip;      // layers left out (measurement and the quality steps)
    uint marchSteps; // corona line-of-sight samples
    uint liveRegions; // regions whose loops can be seen, and which: four bits each
    uint mapLo;
    uint mapHi;
    uint liveEvents;  // eruptions under way and in view, and which: two bits each
    uint eventMap;
    uint spicHalf;    // spicule sheets either side of the limb plane (the collection: 3)
`);
rep("    float t = sun.seconds;\n    float footprint", "    float t = sun.seconds*sun.flow;\n    float footprint");
rep("float3 w = v+0.0045*curlFlow(v*21.0+drift,p);", "float3 w = (sun.skip & 16u) != 0u ? v : v+0.0045*curlFlow(v*21.0+drift,p);");
rep("float small = noise3(w*99.0+drift*2.8)*(1.0-smoothstep(0.54,1.3,99.0*footprint));",
    "float small = (sun.skip & 4u) != 0u ? 0.0 : noise3(w*99.0+drift*2.8)*(1.0-smoothstep(0.54,1.3,99.0*footprint));");
rep("float grains = convection(p*frequency+0.32*eddy+0.23*field(p*30.0+drift)+drift,frequency*footprint);",
    "float grains = -0.08;\n    if ((sun.skip & 1u) == 0u) grains = convection(p*frequency+0.32*eddy+0.23*field(p*30.0+drift)+drift,frequency*footprint);");
rep("float strands = fibrils(w,magnetic-p*dot(p,magnetic),footprint,drift*2.1);",
    "float strands = 0.0;\n    if ((sun.skip & 2u) == 0u) strands = fibrils(w,magnetic-p*dot(p,magnetic),footprint,drift*2.1);");
rep("if (r < 1.19 && sun.spicules > 0.0) gas", "if (r < 1.19 && sun.spicules > 0.0 && (sun.skip & 8u) == 0u) gas");
// The corona's march: a uniform count (the constant made the loop unrollable, and a step can lower it).
rep("    const int steps = 20;\n    for (int i = 0; i < steps; ++i)\n    {\n        // Quadratic spacing",
    "    int steps = int(sun.marchSteps);\n    for (int i = 0; i < steps; ++i)\n    {\n        // Quadratic spacing");
// The cell noise without the library's forced unrolling: 880 lines of generated code otherwise.
rep("float convection(float3 p, float footprint)\n{", `struct Cells { float f1; float f2; };
Cells cells(float3 p, float jitter)
{
    float3 i = floor(p), f = p-i;
    float d1 = 8.0, d2 = 8.0;
    for (int n = 0; n < 27; ++n)
    {
        float3 o = float3(float(n%3),float((n/3)%3),float(n/9))-1.0;
        float3 r = o+0.5+(hash3(i+o)-0.5)*jitter-f;
        float d = dot(r,r);
        bool nearer = d < d1;
        d2 = nearer ? d1 : min(d2,d);
        d1 = nearer ? d : d1;
    }
    Cells c; c.f1 = sqrt(d1); c.f2 = sqrt(d2); return c;
}

float convection(float3 p, float footprint)\n{`);
rep("Cell3 cell = worley(p,0.92);", "Cells cell = cells(p,0.92);");
rep(/\[SkShader\("fragment"\)\]\nfloat4 display\(FullscreenVarying v\) : SV_Target\n\{[\s\S]*?\n\}\n/, `[SkShader("fragment")]
float4 display(FullscreenVarying v) : SV_Target
{
    float3 light = sun.image.SampleLevel(sun.bilinear,v.uv,0.0).rgb;
    float3 halo = sun.glow.SampleLevel(sun.bilinear,v.uv,0.0).rgb;
    float3 hdr = (light+halo*0.25*sun.bloom)*sun.exposure;
    float3 film = 1.0-exp(-hdr);
    float3 c = Srgb.encode(saturate(lerp(hdr,film,sun.grade*(2.0-sun.grade))));
    // The landing's own: the palette towards red, the kindling from the middle out, the far light.
    // As the player's onboarding shader does them, on the encoded picture.
    float3 red = c*lerp(float3(0.95,0.67,0.88),float3(1.0,1.0,1.0),0.8*smoothstep(0.7,0.97,c.g));
    c = max(lerp(c,red,sun.red),0.0);
    float r = length(unproject(v.uv*sun.size));
    float ig = min(sun.ignite,1.0);
    float rim = smoothstep(0.35,0.65,ig)*ig;
    float lit = lerp(0.06,1.0,ig)*smoothstep(0.0,0.35,ig*1.35-r*0.35+0.02);
    c *= (r < 1.0 ? lit : min(lit,rim))*(1.0+0.6*max(sun.ignite-1.0,0.0));
    c *= lerp(float3(1.0,0.45,0.2),float3(1.0,1.0,1.0),smoothstep(0.0,1.0,lit));
    float d = max(r-1.0,0.0);
    float3 far = float3(0.95,0.36,0.11)*exp(-d*1.7)*0.16+float3(0.62,0.13,0.035)*(0.115/(1.0+d*d*1.4));
    c += far*sun.halo*rim*smoothstep(-0.01,0.25,r-1.0);
    return float4(saturate(dither(c,v.position.xy)),1.0);
}
`);

// Only what can be seen: the page works out which regions and eruptions are in view (star.ts) and
// the strips are drawn for those alone. A strand keeps the number it had, so nothing changes shape
// when a region comes into view.
rep("    uint sampleId = instance % sun.segments;\n    uint filament = instance / sun.segments;\n    uint regionId = filament % sun.regionCount;\n    uint strandId = filament / sun.regionCount;",
    "    uint sampleId = instance % sun.segments;\n    uint nth = instance / sun.segments;\n    uint place = nth % sun.liveRegions;\n    uint regionId = (place < 8u ? sun.mapLo >> (4u*place) : sun.mapHi >> (4u*(place-8u))) & 15u;\n    uint strandId = nth / sun.liveRegions;\n    uint filament = strandId*sun.regionCount+regionId;");
rep("    uint sampleId = instance % sun.segments;\n    uint line = instance / sun.segments;\n    uint slot = line % sun.eventCount;\n    uint strandId = line / sun.eventCount;",
    "    uint sampleId = instance % sun.segments;\n    uint nth = instance / sun.segments;\n    uint slot = (sun.eventMap >> (2u*(nth % sun.liveEvents))) & 3u;\n    uint strandId = nth / sun.liveEvents;\n    uint line = strandId*sun.eventCount+slot;");
// Spicules: past 0.11 radii the sheets have faded to a few percent, and the count of sheets is a step's.
rep("if (r < 1.19 && sun.spicules > 0.0", "if (r < 1.12 && sun.spicules > 0.0");
rep("    for (int i = -3; i <= 3; ++i)\n    {\n        float z = float(i)*0.054;", "    int half = int(sun.spicHalf);\n    float sheets = 7.0/float(2*half+1);\n    for (int i = -half; i <= half; ++i)\n    {\n        float z = float(i)*0.162/float(half);");
rep("gas += density*density*along*smoothstep(-0.02-px,0.003,up-crest);", "gas += sheets*density*density*along*smoothstep(-0.02-px,0.003,up-crest);");

const tmp = mkdtempSync(join(tmpdir(), "star-"));
writeFileSync(join(tmp, "star.slang"), src);
const c: any = await resolveCompiler();
const r = await compileGpuShader(c.path, { file: join(tmp, "star.slang"), source: src, sourceName: "star.slang", key: "star" });
writeFileSync(join(tmp, "star.wgsl"), r.wgsl);
const eps: [string, string][] = [
  ["screen", "vert"], ["discVertex", "vert"], ["frontVertex", "vert"], ["strandVertex", "vert"], ["ropeVertex", "vert"],
  ["corona", "frag"], ["front", "frag"], ["prominence", "frag"], ["disc", "frag"],
  ["highlights", "frag"], ["reduceLight", "frag"], ["spread", "frag"], ["display", "frag"],
];
const out: Record<string, string> = {};
const slim = (s: string) => s.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("//")).join("\n");
const naga = (name: string, stage: string, ...more: string[]) => {
  const f = join(tmp, `${name}.${stage}`);
  execFileSync(NAGA, [join(tmp, "star.wgsl"), f, "--profile", "es300", "--entry-point", name, "--shader-stage", stage, "--compact", ...more]);
  return slim(readFileSync(f, "utf8"));
};
for (const [name, stage] of eps) out[name] = naga(name, stage);
// The pass that draws to the canvas keeps GL's own y: everything before it is drawn upside down, as
// the translator arranges for WebGPU's conventions, and this turns the picture the right way up.
out.screenUp = naga("screen", "vert", "--keep-coordinate-space");
rmSync(tmp, { recursive: true });
const file = fileURLToPath(new URL("../src/scripts/v2/star-glsl.ts", import.meta.url));
writeFileSync(file, "// Generated by tools/star-shaders.ts from the Skathi shader collection's star.slang (MIT, Copyright (c) 2026 Argon Inc.). Not edited by hand.\nexport const GLSL: Record<string, string> = " + JSON.stringify(out) + "\n");
console.log("star-glsl.ts:", Object.values(out).join("").length, "bytes of GLSL in", Object.keys(out).length, "shaders");
