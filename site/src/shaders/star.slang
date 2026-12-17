// Adapted for the v2 landing page from skathi-shader-collections, commit 420898d.
// https://github.com/argon-chat/skathi-shader-collections/blob/420898d/src/shaders/star.slang
// MIT, Copyright (c) 2026 Argon Inc. See licenses/text/skathi-shader-collections.txt.
// Changes include culling, adjustable detail, the palette and the ignition effect.

// Star — WebGPU. A linear HDR photosphere, volume transport, bloom
// pyramid and display transform share one module and one uniform layout.
import sk.gpu;
import sk.gpu.fullscreen;
import sk.gpu.sample;
import sk.math;
import sk.noise;
import sk.tone;
import sk.color;

// Keep coordinates, derivatives and integration in float. Bounded noise
// weights and RGB products can use native half on a shader-f16 device.
#ifdef STAR_F16
typedef half Intensity;
typedef half3 Light;
typedef half4 Weights;
#else
typedef float Intensity;
typedef float3 Light;
typedef float4 Weights;
#endif

struct Star
{
    float2 size;
    float seconds;
    float dz;
    float kelvin;
    float darkening;
    float granules;
    float activity;
    float corona;
    float loops;
    float lift;
    float wind;
    float exposure;
    float grade;
    float zoom;
    float tilt;
    float longitude;
    float offsetY;
    float bloom;
    float spin;
    float detail;
    uint segments;
    float rain;
    float spicules;
    uint regionCount;
    float offsetX;
    float ejections;
    float reach;
    float cmePhase;
    uint eventCount;
    float flow;     // the surface's clock against the star's (12: about the earlier sun's pace)
    float ignite;   // 0 a dark disc, 1 lit; past 1 the flare only brightens
    float halo;     // the far light round the disc
    float red;      // palette: 0 as the shader's, 0.7 the owner's choice
    uint fibrilStep; // spacing between samples along the magnetic field
    float strandWeight; // preserve emission when drawing fewer strands
    uint marchSteps; // corona line-of-sight samples
    uint liveRegions; // regions whose loops can be seen, and which: four bits each
    uint mapLo;
    uint mapHi;
    uint liveEvents;  // eruptions under way and in view, and which: two bits each
    uint eventMap;
    uint spicHalf;    // spicule sheets either side of the limb plane (the collection: 3)
    // The CPU also uses these regions to cull off-screen strands. Pack
    // each axis and its scalar into a single std140 vector.
    float4 normalSpan[12];
    float4 eastPower[12];
    float4 northAge[12];
    Texture2D<float4> image;
    Texture2D<float4> glow;
    SamplerState bilinear;
};
ParameterBlock<Star> sun;

float square(float x) { return x * x; }
float2 turn(float2 p, float a)
{
    float c = cos(a), s = sin(a);
    return float2(c*p.x-s*p.y, s*p.x+c*p.y);
}

float pixelSize() { return 2.0 / (min(sun.size.x, sun.size.y) * sun.zoom); }
float fastRotator() { return smoothstep(6600.0, 9600.0, sun.kelvin) * (1.0-sun.dz); }
float polarRadius() { return 1.0 - 0.092*fastRotator(); }

// Integrate Planck radiance against fits to the CIE 1931 observer in the
// vertex stage. The common radiometric scale cancels in the normalization.
// Wyman, Sloan & Shirley (2013), https://jcgt.org/published/0002/02/01/
float lobe(float w, float peak, float left, float right)
{
    return exp(-0.5 * square((w-peak) * (w < peak ? left : right)));
}

float3 observer(float w)
{
    float x = 1.056*lobe(w,599.8,0.0264,0.0323) + 0.362*lobe(w,442.0,0.0624,0.0374)
            - 0.065*lobe(w,501.1,0.0490,0.0382);
    float y = 0.821*lobe(w,568.8,0.0213,0.0247) + 0.286*lobe(w,530.9,0.0613,0.0322);
    float z = 1.217*lobe(w,437.0,0.0845,0.0278) + 0.681*lobe(w,459.0,0.0385,0.0725);
    return float3(x,y,z);
}

float3 continuum(float kelvin)
{
    float3 xyz = 0.0;
    for (int i = 0; i < 40; ++i)
    {
        float w = 385.0 + float(i)*10.0;
        float q = 550.0/w;
        xyz += observer(w) * (q*q*q*q*q / (exp(14387769.0/(w*kelvin)) - 1.0));
    }
    float3 rgb = float3(dot(xyz,float3(3.24045,-1.53714,-0.49853)),
                        dot(xyz,float3(-0.96927,1.87601,0.04156)),
                        dot(xyz,float3(0.05564,-0.20403,1.05723)));
    return max(rgb, 0.0) / max(max(rgb.r,rgb.g),rgb.b);
}

// Hollands et al. (2026), doi:10.1093/rasti/rzag069. Anchor the DZ model
// at the published centre chromaticity and let red lead below mu = 0.2.
float3 spectrum(float3 bb, float mu)
{
    if (sun.dz < 0.5) return bb;
    float3 centre = Color.fromHex(0xD0FFB4u).linear * bb / float3(1.0,0.69667,0.43885);
    float3 limb = lerp(float3(1.0,0.51,0.19),float3(1.0,1.0,0.68),smoothstep(0.0,0.2,mu));
    return lerp(limb,centre,smoothstep(0.20,1.0,mu));
}

// Convection rolls evolve in a rigidly rotating frame. Differential rotation
// transports the centres of finite magnetic regions, never the texture lookup
// of every latitude. That would continuously stretch the surface into bands.
float spinAngle() { return radians(sun.longitude) + sun.spin; }

float3 rotateY(float3 p, float angle)
{
    float2 xz = turn(p.xz,angle);
    return float3(xz.x,p.y,xz.y);
}

float3 stellarFrame(float3 p) { return rotateY(p,spinAngle()); }

// Both atmospheric passes share the oblate disk's orientation and framing.
float2 unproject(float2 pixel)
{
    float2 point = (pixel-0.5*sun.size)*pixelSize()-float2(sun.offsetX,sun.offsetY);
    return turn(point,-radians(sun.tilt))/float2(1.0,polarRadius());
}

float2 project(float2 plane)
{
    return turn(plane*float2(1.0,polarRadius()),radians(sun.tilt))+float2(sun.offsetX,sun.offsetY);
}

struct Region
{
    float3 normal;
    float3 east;
    float3 north;
    float span;
    float power;
    float eruptionAge;
};

// The same clock drives the temporary heating at the footpoints and the
// front launched there. Secondary regions erupt between the large events.
float eventClock(uint id)
{
    float delay = id == 10u ? 0.0 : id == 1u ? 0.45 : id == 8u ? 0.67 : 0.87;
    return sun.seconds/18.0+sun.cmePhase-delay;
}

Region activeRegion(uint id)
{
    Region reg;
    reg.normal = sun.normalSpan[id].xyz;
    reg.span = sun.normalSpan[id].w;
    reg.east = sun.eastPower[id].xyz;
    reg.power = sun.eastPower[id].w;
    reg.north = sun.northAge[id].xyz;
    reg.eruptionAge = sun.northAge[id].w;
    return reg;
}

// The value-only path of sk.noise.Simplex. The four corners of a
// tetrahedron share two Z hashes and three YZ hashes. Keep the lattice
// and distances in float, then weight four bounded contributions together.
float gradientDot(uint hashValue, float3 offset)
{
    uint axis = (hashValue >> 6u) % 3u;
    float a = axis == 2u ? offset.y : offset.x;
    float b = axis == 0u ? offset.y : offset.z;
    return ((hashValue & 16u) != 0u ? -a : a) + ((hashValue & 32u) != 0u ? -b : b);
}

float noise3(float3 p)
{
    float3 cell = floor(p+(p.x+p.y+p.z)*(1.0/3.0));
    float3 a = p-cell+(cell.x+cell.y+cell.z)*(1.0/6.0);
    float3 g = step(a.yzx,a);
    float3 i1 = min(g,1.0-g.zxy), i2 = max(g,1.0-g.zxy);
    float3 b = a-i1+1.0/6.0, c = a-i2+2.0/6.0, d = a-0.5;
    uint3 base = uint3(int3(cell));
    uint z0 = pcg(base.z), z1 = pcg(base.z+1u);
    uint yz0 = pcg(base.y+z0), yz1 = pcg(base.y+1u+z1);
    uint yzMid = pcg(base.y+(g.y > 0.0 ? 1u+z0 : z1));
    // Test Y and Z directly so ties on the cell diagonal also match Simplex.
    uint yzB = i1.y+i1.z == 0.0 ? yz0 : yzMid;
    uint yzC = i2.y+i2.z == 2.0 ? yz1 : yzMid;
    float4 slopes = float4(
        gradientDot(pcg(base.x+yz0),a),
        gradientDot(pcg(base.x+uint(i1.x)+yzB),b),
        gradientDot(pcg(base.x+uint(i2.x)+yzC),c),
        gradientDot(pcg(base.x+1u+yz1),d));
    // Double the falloff before taking its fourth power to keep it in [0,1].
    Weights t = Weights(max(1.0-2.0*float4(dot(a,a),dot(b,b),dot(c,c),dot(d,d)),0.0));
    t *= t;
    return float(dot(t*t,Weights(slopes)))*(85.0*0.7071067811865475/16.0);
}

float3 field(float3 p)
{
    return float3(noise3(p), noise3(p.yzx+7.13), noise3(p.zxy-2.47));
}

// The analytic gradient of a scalar stream function gives a tangential,
// divergence-free velocity. Small cells travel along the larger currents.
float3 curlFlow(float3 p, float3 normal)
{
    return cross(Simplex.derivatives(p).yzw,normal) * 0.27;
}

struct Cells { float f1; float f2; };
Cells cells(float3 p, float jitter)
{
    float3 i = floor(p), f = p-i;
    float d1 = 8.0, d2 = 8.0;
    int3 cell = int3(i);
    for (int z = -1; z <= 1; ++z)
    for (int y = -1; y <= 1; ++y)
    for (int x = -1; x <= 1; ++x)
    {
        // Neighbours are already integer cells. Skip floor and conversion
        // for every one of the 27 hash lookups.
        int3 o = int3(x,y,z);
        float3 seed = float3(pcg3d(uint3(cell+o)) >> 8u)*(1.0/16777216.0);
        float3 r = float3(o)+0.5+(seed-0.5)*jitter-f;
        float d = dot(r,r);
        bool nearer = d < d1;
        d2 = nearer ? d1 : min(d2,d);
        d1 = nearer ? d : d1;
    }
    Cells c; c.f1 = sqrt(d1); c.f2 = sqrt(d2); return c;
}

float convection(float3 p, float footprint)
{
    float visibility = 1.0-smoothstep(0.33,1.05,footprint);
    if (visibility <= 0.0) return 0.0;
    Cells cell = cells(p,0.92);
    float lanes = 1.0 - smoothstep(0.0,0.12+0.14*footprint,cell.f2-cell.f1);
    return (0.30-lanes+0.52*(0.25-cell.f1*cell.f1))*visibility;
}

// Short streamline convolution in the tangent plane. The magnetic field bends
// the streaks around each pair of poles. Its projection shortens at the limb.
float fibrils(float3 p, float3 direction, float footprint, float3 drift)
{
    float freq = 91.0 * sun.detail;
    float3 trail = direction * rsqrt(0.06 + dot(direction,direction));
    float3 at = p*freq + drift;
    float sum = 0.0;
    int stepSize = int(sun.fibrilStep);
    for (int i = -4; i <= 4; i += stepSize)
    {
        float f = float(i);
        sum += noise3(at + trail*(f*0.42)) * (1.0-0.032*f*f);
    }
    // The full kernel has weight 7.08, the five-tap kernel 3.72.
    float weight = stepSize == 1 ? 0.34 : 0.34*7.08/3.72;
    return sum * weight * (1.0-smoothstep(0.65,1.4,freq*footprint));
}

// x is normalized continuum radiance, y is the magnetically heated layer.
float2 photosphere(float3 p, float mu, float px)
{
    float t = sun.seconds*sun.flow;
    float footprint = px / max(0.18,sqrt(mu));
    float3 drift = t*float3(0.042,0.023,-0.032);
    float3 flow = curlFlow(p*2.7+drift*0.33,p);
    float3 q = p+0.023*flow;
    float3 eddy = curlFlow(q*8.6-drift*0.73,p);
    float3 v = q+0.011*eddy;
    float3 w = v+0.0045*curlFlow(v*21.0+drift,p);
    float a = noise3(q*3.1+0.51+drift*0.24);
    float b = noise3(w*13.4-drift*0.54);
    float fine = noise3(w*38.0-drift*1.7);
    float small = noise3(w*99.0+drift*2.8)*(1.0-smoothstep(0.54,1.3,99.0*footprint));
    float frequency = 106.0 * sun.detail;
    float grains = convection(p*frequency+0.32*eddy+0.23*field(p*30.0+drift)+drift,frequency*footprint);

    float faculae = 0.0, spot = 0.0, energy = 0.0;
    float wave = 0.0;
    float3 magnetic = flow*0.57+eddy*0.22;
    for (uint i = 0u; i < sun.regionCount; ++i)
    {
        Region reg = activeRegion(i);
        float3 delta = p-reg.normal;
        // An EUV-like pulse runs over the low corona. Use chord distance on
        // the sphere, so the wave foreshortens at the limb like the spots.
        float age = reg.eruptionAge;
        if (age > 0.09 && age < 0.46)
        {
            float angle = (age-0.09)*3.95;
            float radius = 2.0*sin(0.5*angle);
            float edge = length(delta)-radius+0.035*a+0.011*b;
            float width = 0.032+0.042*angle;
            float fade = smoothstep(0.09,0.17,age)*(1.0-smoothstep(0.22,0.46,age));
            float pulse = exp(-square(edge/width))-0.46*exp(-square((edge+2.2*width)/(1.65*width)));
            wave += fade*pulse*reg.power*(i == 10u ? 1.0 : 0.45);
        }
        if (dot(delta,delta) > 0.25) continue;
        float3 tangent = delta + 0.008*eddy + 0.8*(w-v);
        float2 d = float2(dot(tangent,reg.east),dot(tangent,reg.north))/reg.span;
        // A pair of buried magnetic sources. The field is continuous across
        // the polarity inversion line and fans out near each footpoint.
        float2 plus = d-float2(0.82,0.0), minus = d+float2(0.82,0.0);
        float ip = rsqrt(dot(plus,plus)+0.085), im = rsqrt(dot(minus,minus)+0.085);
        float2 dipole = plus*(ip*ip*ip)-minus*(im*im*im);
        magnetic += reg.power*(reg.east*dipole.x+reg.north*dipole.y);
        float2 pole = float2(abs(d.x)-0.82,d.y);
        float radial = length(pole)*(1.0+0.11*fine+0.07*small);
        float core = 1.0-smoothstep(0.095,0.21,radial);
        float fringe = 1.0-smoothstep(0.16,0.38,radial);
        float mask = exp(-0.49*d.x*d.x - 1.62*d.y*d.y);
        float power = reg.power*smoothstep(0.34,0.81,reg.power);
        spot = max(spot, (0.76*core+0.37*fringe)*power);
        energy += power * mask;
        faculae += power * exp(-square((radial-0.41)*3.25));
    }
    float strands = fibrils(w,magnetic-p*dot(p,magnetic),footprint,drift*2.1);
    float granulation = 0.53*grains + 0.36*fine + 0.19*small + 0.37*b + 0.52*strands;
    float enhanced = sun.grade*(2.0-sun.grade);
    float cooling = min(0.93,spot*min(1.0,sun.activity*1.48)*(0.93+0.17*strands));
    float thermal = 1.0 + sun.granules*(0.047+0.078*enhanced)*granulation;
    float intensity = square(square(thermal))*(1.0-cooling);
    // Power-2 limb darkening and an illustrative gravity-darkened equator.
    intensity *= 1.0-sun.darkening*(1.0-pow(mu,0.80));
    intensity *= 1.0-fastRotator()*0.22*(1.0-p.y*p.y);
    float shear = noise3(v*5.7+drift*0.35)+0.13*b+0.048*fine;
    float polarity = noise3(q*1.65-drift*0.22+3.1);
    float band = abs(a+0.24*polarity+0.16*b+0.045*fine);
    float filament = exp(-16.0*band)*smoothstep(0.08,0.53,shear+0.17*polarity);
    float hole = smoothstep(0.19,0.85,-0.73*a+0.35*polarity+0.22*b+0.11*fine);
    float transmittance = exp(-filament*(1.67+0.75*strands))*(1.0-0.41*hole);
    intensity *= lerp(1.0,transmittance*(0.95+0.21*a+0.12*shear),enhanced*min(1.0,0.11+sun.activity));
    intensity *= lerp(1.0,0.68+0.43*mu,enhanced);

    intensity *= exp(0.38*enhanced*sun.ejections*wave*saturate(0.68+0.37*b+0.23*fine));
    float network = exp(-7.3*abs(b+0.25*fine+0.12*small));
    float ribbon = exp(-12.0*abs(shear+0.055*strands));
    float knots = max(0.0,0.88+0.42*fine+0.29*strands+0.21*small);
    float heat = (0.73*energy+0.72*faculae)*(0.25+1.79*ribbon+0.57*network)*knots*knots;
    heat *= 0.80+0.95*smoothstep(0.47,1.22,energy+0.46*faculae);
    heat += (0.075+0.15*saturate(a+0.29))*network*(0.57+0.53*knots);
    return float2(intensity,heat*sun.activity*(1.0-cooling)*(0.80+0.34*mu));
}

// Closed magnetic loops have a much finer texture than the diffuse wind.
float canopyLight(float3 flow, float broad, float plume, float height, float jacobian)
{
    float potential = (broad+0.13*plume)*exp(-height*7.8);
    float3 flux = float3(potential*15.0,flow.x+flow.z,2.4*flow.y+0.08*sun.seconds);
    float sheets = noise3(flux)+0.48*noise3(flux*2.35);
    float cloud = max(0.0,0.22+0.83*sheets+0.26*plume);
    return cloud*cloud*jacobian*exp(-height*15.0)*(1.0-smoothstep(0.23,0.32,height));
}

float3 windFlow(float3 n, float ir, float3 drift)
{
    float3 dipole = normalize(float3(0.21,1.0,-0.13));
    return normalize(n+(1.0-ir)*(0.31*drift+0.36*dot(n,dipole)*dipole));
}

// Evaluate the two samples closest to the tangent point in the full-size
// disc pass. Their contribution is exactly the one omitted by corona().
float innerCanopy(float2 plane, float r)
{
    float b = max(1.0,r);
    float s = 1.0/float(sun.marchSteps);
    float q = s*(0.48+1.35*s);
    float inv = rsqrt(1.0+q*q);
    float height = b/inv-1.0;
    if (height >= 0.32) return 0.0;
    float jacobian = b*(0.48+2.7*s)*(2.0*s);
    float3 axis = stellarFrame(float3(plane/r,0));
    float3 view = stellarFrame(float3(0,0,1));
    float3 drift = field(axis*2.35+sun.seconds*0.012);
    float light = 0.0;
    for (int i = -1; i <= 1; i += 2)
    {
        float3 flow = windFlow((axis+view*(q*float(i)))*inv,inv/b,drift);
        float broad = noise3(flow*3.45+0.014*sun.seconds);
        float plume = noise3(flow*13.0+0.03*sun.seconds);
        light += canopyLight(flow,broad,plume,height,jacobian);
    }
    return light*sun.wind*sqrt(sun.activity);
}

// Integrate a tilted, corrugated current sheet and polar wind along the line
// of sight. At impact parameter b, z = b*q and dz = b*dq. Inverse-square
// illumination multiplies the r^-2 wind and the steeper r^-6 inner density.
[SkShader("fragment")]
float4 corona(FullscreenVarying v) : SV_Target
{
    float2 plane = unproject(v.uv*sun.size);
    float r = length(plane);
    if (r < 0.92 || r > 3.7) return 0.0;
    float b = max(1.0,r);
    float h = b-1.0;
    float background = 0.010/(b*b*b) + 0.096*exp(-h*12.0);
    float taper = 1.0-smoothstep(2.5,3.7,b);
    if (sun.wind <= 0.0) return float4(background*taper,0,0,0);

    float3 axis = stellarFrame(float3(plane/r,0.0));
    float3 view = stellarFrame(float3(0,0,1));
    float t = sun.seconds;
    // Trace an open field line back toward the surface. The lateral drift
    // saturates with altitude as the initially bent field becomes radial.
    float3 dipole = normalize(float3(0.21,1.0,-0.13));
    float3 drift = field(axis*2.35+t*0.012);
    float expansion = h/(0.23+h);
    float3 foot = normalize(axis + expansion*(0.23*drift+dipole*0.28*dot(axis,dipole)));
    float3 stream = normalize(foot+0.028*expansion*field(foot*6.0+t*0.03));
    float packet = noise3(stream*8.0-axis*(5.0*h-0.39*t));
    float striae = 0.52*noise3(stream*19.0)+0.34*noise3(stream*49.0)+0.17*noise3(stream*110.0);
    float fine = square(max(0.0,0.82+striae+0.43*packet));
    float belts = 0.0;
    float3 tangent = cross(view,axis);
    // Closed fields spread out from both roots, narrowing to a cusp above
    // the arcade. Warping the cross-section preserves the dark channel inside.
    for (uint j = 0u; j < sun.regionCount; ++j)
    {
        Region reg = activeRegion(j);
        float3 delta = axis-reg.normal;
        if (dot(delta,delta) > 0.96) continue;
        float z = dot(delta,view);
        float span = reg.span;
        float shear = 0.12*sin(2.4*float(j)+t*0.057);
        float x = dot(delta,tangent)-expansion*(shear+0.086*drift.z);
        float altitude = h/(0.21+span*1.35);
        float edge = (0.07+span)*(1.0+altitude)*exp(-altitude*1.98);
        float w = abs(x+0.021*packet)-edge;
        float width = 0.044+0.16*edge;
        float layers = noise3(float3(w*48.0,altitude*1.7-t*0.36,float(j)));
        float folds = exp(-square((w+0.009*layers)/width))*(0.68+0.64*layers);
        float base = exp(-square(w/(width*2.37)));
        float angle = (1.0-smoothstep(0.32,0.96,dot(delta,delta)))*exp(-9.0*z*z);
        belts += reg.power*(0.59*folds+0.34*base)*angle;
    }

    float body = 0.0;
    float canopy = 0.0;
    int steps = int(sun.marchSteps);
    for (int i = 0; i < steps; ++i)
    {
        // Quadratic spacing resolves the material close to the tangent point.
        float s = (float(i)+0.5)*(2.0/float(steps))-1.0;
        float q = s*(0.48+1.35*abs(s));
        float jacobian = b*(0.48+2.7*abs(s))*(2.0/float(steps));
        float inv = rsqrt(1.0+q*q);
        float3 n = (axis+view*q)*inv;
        float ir = inv/b;
        float3 flow = windFlow(n,ir,drift);
        float broad = noise3(flow*3.45 + 0.014*t);
        float sheet = dot(flow,dipole)+0.28*broad+0.11*flow.z;
        float fold = exp(-square(sheet/(0.048+0.23*square(ir*ir))));
        float plume = noise3(flow*13.0+0.03*t);
        float dense = square(max(0.0,0.71+0.82*broad+0.48*plume));
        float illumination = 1.0+q*q*inv*inv;
        body += (0.23*dense+fold*(0.48+0.51*dense))*square(ir*ir)
              * (0.19+square(ir*ir))*illumination*jacobian;

        float height = b/inv-1.0;
        if (height < 0.32 && i != steps/2-1 && i != steps/2)
            canopy += canopyLight(flow,broad,plume,height,jacobian);
    }

    float breeze = (0.012+0.101*body)*(0.65+0.43*fine);
    float wind = breeze*exp(-h*1.2)+0.41*belts*exp(-h*5.9)*(0.62+0.62*fine);
    return float4((background+sun.wind*wind)*taper,sun.wind*canopy*sqrt(sun.activity),0,0);
}

// A much thinner layer needs full resolution. The inclination and length
// of the spicules vary with the local flow. Only the gas covers the limb.
float chromosphere(float2 plane, float r, float px)
{
    float t = sun.seconds;
    // Multiple gas sheets cross a grazing ray. Resolve their emitting tips
    // and integrate the low-lying haze instead of drawing a hard outline.
    float3 n = stellarFrame(float3(plane/r,0));
    float3 view = stellarFrame(float3(0,0,1));
    float h = r-1.0;
    float gas = 0.0;
    int halfCount = int(sun.spicHalf);
    float sheets = 7.0/float(2*halfCount+1);
    for (int i = -halfCount; i <= halfCount; ++i)
    {
        float z = float(i)*0.162/float(max(1,halfCount));
        float3 layer = normalize(n+view*z);
        float3 drift = field(layer*5.7+t*0.04);
        float up = h+0.5*z*z;
        float3 root = layer+max(0.0,up)*(drift*0.73+0.28*field(layer*26.0-t*0.056));
        float cell = noise3(root*24.0-t*0.06);
        float thread = noise3(root*98.0+0.14*t);
        float grain = noise3(root*213.0+t*0.17);
        float heating = 0.55+0.57*drift.x+0.24*cell;
        float crest = 0.0034*cell + 0.0016*thread;
        float altitude = max(0.0,up-crest);
        float density = max(0.0,heating+0.61*thread+0.33*grain);
        float pulse = noise3(root*82.0-21.0*altitude+t*0.51);
        float along = exp(-altitude/(0.004+0.016*density))*(0.76+0.69*pulse);
        gas += sheets*density*density*along*smoothstep(-0.02-px,0.003,up-crest);
    }
    float rim = exp(-abs(h)/(0.0047+px*0.5));
    float visible = smoothstep(-0.035,-0.002,h)*(1.0-smoothstep(0.11,0.19,h));
    return (0.26*rim+0.32*gas)*visible;
}

// Camera response in linear HDR. Separate channel gains define the enhanced
// palette. No clipping or gamma encoding before the bloom passes.
float3 radiance(float quiet, float active, float3 bb, float mu)
{
    float3 natural = spectrum(bb,mu)*(quiet + 0.12*active);
    float hot = smoothstep(5900.0,9000.0,sun.kelvin);
    float gold = smoothstep(3900.0,6080.0,sun.kelvin);
    float3 channels = lerp(float3(1.38,0.042,0.001),float3(1.88,0.224,0.004),gold);
    float3 power = float3(1.78,2.63,4.54);
    channels = lerp(channels,float3(0.38,0.87,2.30),hot);
    power = lerp(power,float3(3.21,2.53,1.54),hot);
    if (sun.dz > 0.5)
    {
        channels = lerp(float3(1.7,0.59,0.07),float3(0.36,1.64,0.23),smoothstep(0.0,0.27,mu));
        power = float3(2.35,1.6,2.22);
    }
    float3 film = channels*pow(min(quiet+active,3.8),power);
    return lerp(natural,min(film,16.0),sun.grade*(2.0-sun.grade));
}

struct DiscVertex
{
    float4 position : SV_Position;
    float3 bb : TEXCOORD0;
    float3 windLight : TEXCOORD1;
    float3 canopyLight : TEXCOORD2;
};

[SkShader("vertex")]
DiscVertex discVertex(uint id : SV_VertexID)
{
    DiscVertex v;
    v.position = fullscreenVertex(id).position;
    v.bb = continuum(sun.kelvin);
    // The response to these two fixed intensities is uniform across the sky.
    v.windLight = radiance(0.59,0.0,v.bb,0.78);
    v.canopyLight = 1.3*radiance(0.94,0.0,v.bb,0.78);
    return v;
}

// A coronal mass ejection starts above a pair of spots, accelerates and
// expands. The same local frame drives the compression front, the lifting
// flux rope and the plasma that drains into the arcade below it.
struct Ejection
{
    Region reg;
    float age;
    float power;
    float distance;
    float width;
    float3 centre;
    float seed;
};

Ejection launch(uint slot)
{
    uint id = slot == 0u ? 10u : slot == 1u ? 1u : slot == 2u ? 8u : 0u;
    float clock = eventClock(id);
    float3 seed = hash3(410.0+float(id)+floor(clock)*13.0);
    Region reg = activeRegion(id);
    float age = reg.eruptionAge;
    float rise = max(0.0,age-0.045);
    // The integral of an exponentially accelerating outflow. Initial
    // velocity is zero and asymptotic velocity depends on the event.
    float travel = rise-(1.0-exp(-rise*6.8))/6.8;
    float distance = sun.reach*travel*(2.85+1.05*seed.x)*(reg.span/0.17);
    float width = reg.span*1.18+distance*(0.38+0.14*seed.y);
    float2 drift = (seed.yz-0.5)*distance*0.52;
    float3 offset = drift.x*reg.east+drift.y*reg.north;
    float visible = smoothstep(0.015,0.17,age)*(1.0-smoothstep(0.46,0.73,age));
    Ejection e;
    e.reg = reg;
    e.age = age;
    e.power = sun.ejections*visible*reg.power*(slot == 0u ? 1.0 : 0.28);
    e.distance = distance;
    e.width = width;
    e.centre = reg.normal*(1.0+0.65*reg.span+distance)+offset;
    e.seed = seed.z*21.0;
    return e;
}

struct FrontRay
{
    float4 position : SV_Position;
    float3 origin : TEXCOORD0;
    float3 direction : TEXCOORD1;
    float4 event : TEXCOORD2;
    float4 centreDepth : TEXCOORD3;
};

float3 inRegion(float3 p, Region reg)
{
    return float3(dot(p,reg.east),dot(p,reg.north),dot(p,reg.normal));
}

// Cover just the moving volume. Measure distances in units of its current
// radius so the shell retains the same sampling density during expansion.
[SkShader("vertex")]
FrontRay frontVertex(uint id : SV_VertexID, uint instance : SV_InstanceID)
{
    Ejection e = launch(instance);
    float3 centre = rotateY(e.centre,-spinAngle());
    float2 corner = float2(float(id%2u),float(id/2u))*2.0-1.0;
    float2 plane = centre.xy+corner*(e.power > 0.0 ? 1.8*e.width : 0.0);
    FrontRay v;
    v.position = float4(project(plane)*float2(2,-2)/(sun.size*pixelSize()),0,1);
    v.origin = inRegion(stellarFrame(float3(plane-centre.xy,0.0)),e.reg)/e.width;
    v.direction = inRegion(stellarFrame(float3(0,0,1)),e.reg);
    v.event = float4(e.age,e.power,e.distance,e.seed);
    v.centreDepth = float4(centre.z,e.width,plane);
    return v;
}

// Accumulate the swept-up shell and the low-density cavity separately.
// The last channel removes background coronal light inside the cavity.
[SkShader("fragment")]
float4 front(FrontRay ray) : SV_Target
{
    float extent = 3.24-dot(ray.origin,ray.origin);
    if (extent <= 0.0) discard;
    float hi = sqrt(extent), lo = -hi;
    float2 plane = ray.centreDepth.zw;
    float r2 = dot(plane,plane);
    if (r2 < 1.0) lo = max(lo,(sqrt(1.0-r2)-ray.centreDepth.x)/ray.centreDepth.y);
    if (lo >= hi) discard;
    float age = ray.event.x, seed = ray.event.w;
    float light = 0.0, cavity = 0.0;
    int steps = sun.marchSteps >= 12u ? 40 : int(sun.marchSteps)*2;
    float ds = (hi-lo)/float(steps);
    for (int i = 0; i < steps; ++i)
    {
        float3 p = ray.origin+ray.direction*(lo+(float(i)+0.5)*ds);
        float3 q = float3(p.x+0.13*p.z*p.z,1.22*p.y,p.z);
        q.z -= (0.32*sin(seed+0.74)+0.26)*q.x;
        float3 advected = q*1.87+float3(seed,age*1.9,-age*2.7);
        float fold = noise3(advected);
        float billow = noise3(advected*2.67+fold*0.37);
        float3 surface = float3(q.xy/max(0.38,1.0+0.25*q.z),max(0.0,q.z));
        float r = length(surface);
        float d = r-1.0+0.089*fold+0.041*billow;
        float cap = smoothstep(-1.32,0.80,q.z)*(1.0-smoothstep(2.30,3.22,dot(p,p)));
        cavity += (1.0-smoothstep(0.55,0.98,r))*cap*ds;
        if (d < -0.38 || d > 0.34 || cap <= 0.0) continue;
        // Grazing rays see a much larger column of compressed material.
        float grazing = 1.0-abs(dot(surface,ray.direction))/r;
        float streaks = noise3(float3(23.0*d,2.1*q.x+seed,2.7*q.z-age*5.0));
        float wisps = noise3(advected*6.4+billow*0.72);
        float density = max(0.0,0.58+0.32*fold+0.55*streaks+0.4*billow+0.48*wisps);
        float sheet = exp(-square((d+0.010*wisps)/0.044));
        float sheath = exp(-square((d+0.13+0.026*fold)/0.089));
        float shock = exp(-square((d-0.17-0.038*fold)/0.038));
        light += cap*(0.058+square(grazing))*density*density*(sheet+0.46*sheath+0.32*shock)*ds;
    }
    float strength = ray.event.y/(1.0+2.7*ray.event.z*ray.event.z);
    return strength*float4(0,0,light*1.52,cavity*2.0);
}

// A magnetic arcade consists of sheared fans with common footpoints. The
// strands expand as they rise, then braid and drain back towards the surface.
// Work in the same rotating basis as the paired spots in photosphere().
struct Arcade
{
    Region reg;
    float3 fan;
    float3 strand;
    float age;
    float phase;
    float drainage;
};

float3 fieldLine(Arcade a, float u)
{
    float angle = u*3.14159265;
    float x = -cos(angle), rise = sin(angle);
    float3 f = a.fan, s = a.strand-0.5;
    float shear = cos(a.phase)*0.33 + 0.19*sin(a.phase+sun.seconds*0.27);
    float lift = smoothstep(0.0,0.82,a.age);
    float twist = u*(5.2+f.z*4.4) + f.y*7.0 + a.phase + 0.62*sun.seconds;
    float2 braid = turn(s.xy,twist)*0.21*rise;
    float rack = f.x+0.17*s.z;
    float loop = (0.20+1.18*rack+0.69*lift)*(0.91+0.12*sin(a.phase+sun.seconds*0.45));
    // An eruption opens one side of the arcade while its roots stay put.
    float eruption = smoothstep(0.18,0.74,a.age)*smoothstep(0.3,0.87,f.x);
    float lean = shear + (f.y-0.5)*0.51 + eruption*0.55*sin(a.phase+f.z*3.2);
    float speed = u*4.0-0.41*sun.seconds+a.phase;
    float wave = 0.022*sin(speed*2.7+f.x*5.0)+0.008*sin(speed*5.1+s.x);
    float height = rise*(loop*(1.0+0.39*x*lean+0.12*eruption)+braid.y+wave);
    // Distribute the roots across each magnetic pole. Only the raised
    // portion moves as the field expands and twists.
    float halfSpan = 0.82+0.40*(rack-0.5)+(0.26+0.32*eruption)*rise*lift;
    float east = x*halfSpan+rise*(lean*height+wave);
    float north = (f.z-0.5)*(0.38+rise)+0.34*rise*sin(twist*0.54)+0.08*s.x;
    // The lower field lines contract into a curtain beneath the expanding arch.
    height *= 1.0-a.drainage*(0.20+0.50*a.strand.z);
    east *= 1.0-a.drainage*rise*0.25;
    float3 cloud = float3(east+braid.x,north+braid.y,height);
    float3 coord = cloud*2.13+float3(a.phase,0.18*sun.seconds,0.09*sun.seconds);
    float3 eddy = field(coord)*0.068+field(coord*2.64)*0.021;
    height += rise*eddy.z;
    float3 foot = a.reg.normal+a.reg.span*(a.reg.east*(cloud.x+rise*eddy.x)+a.reg.north*(cloud.y+rise*eddy.y));
    return normalize(foot)*(1.0+a.reg.span*sun.lift*height);
}

struct Filament
{
    float4 position : SV_Position;
    float2 depthAlong : TEXCOORD0;
    float4 profile : TEXCOORD1;
};

// Splat each plasma element as an anisotropic Gaussian. Preserve its
// integral as the projected length changes and its width becomes subpixel.
Filament splat(uint id, float3 a, float3 b, float width, float3 energy)
{
    float3 start = rotateY(a,-spinAngle());
    float3 stop = rotateY(b,-spinAngle());
    float3 p = 0.5*(start+stop);
    float2 delta = project(stop.xy)-project(start.xy);
    float stepLength = length(delta);
    float2 tangent = stepLength > 1e-7 ? delta/stepLength : float2(1.0,0.0);
    float2 ortho = float2(-tangent.y,tangent.x);
    float2 corner = float2(float(id%2u),float(id/2u))*2.0-1.0;
    float px = pixelSize();
    float sigma = sqrt(width*width+square(0.56*px));
    float along = sqrt(square(0.87*sigma)+square(0.67*stepLength));
    float projected = sqrt(square(stepLength)+square(0.26*(stop.z-start.z)));
    float2 pos = project(p.xy)+ortho*corner.x*4.8*sigma+tangent*corner.y*2.35*along;

    Filament v;
    v.position = float4(pos*float2(2,-2)/(sun.size*px),0,1);
    v.depthAlong = float2(p.z,corner.y*2.35);
    // Divide by the longitudinal Gaussian integral, sqrt(pi) * along.
    float weight = projected*width/(1.772454*along*sigma);
    v.profile = float4(corner.x*4.8,energy*(weight*sun.strandWeight));
    return v;
}

[SkShader("vertex")]
Filament strandVertex(uint id : SV_VertexID, uint instance : SV_InstanceID)
{
    uint sampleId = instance % sun.segments;
    uint nth = instance / sun.segments;
    uint place = nth % sun.liveRegions;
    uint regionId = (place < 8u ? sun.mapLo >> (4u*place) : sun.mapHi >> (4u*(place-8u))) & 15u;
    uint strandId = nth / sun.liveRegions;
    uint filament = strandId*sun.regionCount+regionId;
    float t = sun.seconds;
    Arcade a;
    a.reg = activeRegion(regionId);
    a.phase = float(regionId)*2.39996323;
    a.fan = hash3(float(strandId%8u)*17.0+float(regionId)*151.0+31.0);
    a.strand = hash3(float(filament)+2167.0);
    a.drainage = smoothstep(0.64,0.97,a.strand.y);
    a.age = frac(a.fan.z+t*(0.047+0.029*a.fan.y));
    float envelope = smoothstep(0.0,0.19,a.age)*(1.0-smoothstep(0.65,1.0,a.age));
    float du = 1.0/float(sun.segments);
    float u = (float(sampleId)+0.5)*du;
    float3 start = fieldLine(a,float(sampleId)*du);
    float3 stop = fieldLine(a,float(sampleId+1u)*du);
    float width = a.reg.span*(0.0037+0.014*square(a.strand.x));

    // Condensations accelerate down each leg. Sample noise in travelling
    // coordinates so neighbouring strands carry coherent packets of plasma.
    float leg = 2.0*u-1.0;
    float fallTime = sqrt(0.013+abs(leg));
    float travel = fallTime-(0.19+0.13*a.fan.x)*t;
    float3 q = float3(travel*4.3,a.phase+a.fan.x*8.0,a.strand.y*1.6+leg);
    float knots = noise3(q)+0.54*noise3(q*2.71)+0.24*noise3(q*6.13);
    float clumps = square(saturate(0.32+0.73*knots));
    float wave = frac(travel*1.41+a.fan.y+a.strand.y*0.29+leg*0.12)-0.5;
    float tail = wave < 0.0 ? 6.4 : 20.0;
    float rain = sun.rain*exp(-square(wave*tail))*smoothstep(0.17,0.5,fallTime);
    float foot = square(square(leg));
    // The tenuous upper canopy fades before the dense falling material.
    float emissivity = 0.62+0.38*cos(a.phase+leg*2.2+0.5*t+a.fan.x*4.3);
    float mass = envelope*a.reg.power*sun.loops*(0.28+0.94*a.strand.z);
    float heating = 0.9+0.75*leg*sin(a.phase*1.41+t*0.28);
    float hot = mass*(0.012+1.47*clumps*emissivity+0.10*foot)*heating*(0.28+0.74*a.fan.y);
    float drops = mass*rain*(0.17+1.28*clumps)*(0.55+0.95*a.drainage);
    float cool = mass*(1.0-foot)*(1.0-clumps)*(0.25+0.75*a.fan.x);
    return splat(id,start,stop,width,float3(hot,cool,drops));
}

// The heavy material follows a bundle of helices. A fraction stretches into
// a trailing sheet while the spine lifts clear of its two footpoints.
float3 ropePoint(Ejection e, float3 fan, float3 strand, float u)
{
    float angle = (u-0.5)*(4.32+0.61*fan.z);
    float x = sin(angle), z = cos(angle);
    float leg = 2.0*u-1.0;
    float crown = 1.0-leg*leg;
    float twist = u*(11.2+fan.x*4.8)-e.age*8.6+fan.z*6.28;
    float2 helix = turn(fan.xy-0.5,twist)*(0.39+0.21*crown)
                 + turn(strand.xy-0.5,twist*1.43)*0.12;
    float detach = smoothstep(0.12,0.52,e.age+0.15*(fan.z-0.42)+leg*0.055);
    float lift = pow(detach,0.48+3.1*fan.y);
    float bend = 0.32*sin(e.seed+e.age*4.2);
    float3 q = float3(x*(0.55+helix.x)+bend*z,helix.y+0.32*leg,
                      z*(0.43+helix.x)-0.23+0.17*x+0.054*sin(angle*3.1+e.seed));
    // The spine rolls up on one flank as the overlying field opens.
    float2 pivot = float2(0.26*sin(e.seed),0.14);
    float2 bendPlane = q.xz-pivot;
    float roll = detach*(1.9+1.4*fan.z)*exp(-2.9*dot(bendPlane,bendPlane));
    q.xz = turn(bendPlane,roll)+pivot;
    float3 at = q*2.35+float3(e.seed,e.age*1.8,-e.age*2.8);
    q += field(at)*0.08 + field(at*2.94)*0.029;
    float3 core = e.centre+e.width*(e.reg.east*q.x+e.reg.north*q.y+e.reg.normal*q.z);
    float3 anchor = normalize(e.reg.normal+e.reg.span*(e.reg.east*leg*(0.66+0.34*strand.x)
                                     +e.reg.north*0.42*(fan.z-0.5)));
    float tether = square(leg*leg)*(1.0-lift);
    float wave = 0.22*sin(leg*8.0+e.seed+fan.y*2.8+e.age*12.0);
    float3 trail = e.reg.east*(wave+0.38*(fan.z-0.5))+e.reg.north*0.39*strand.y;
    return lerp(core,anchor,tether)+e.width*trail*(4.0*tether*(1.0-tether));
}

// Swept field lines trace the compression front. The angular parameter
// runs along the cap and continues down the flanks in the wake.
float3 mantlePoint(Ejection e, float3 fan, float3 strand, float u)
{
    float angle = (u-0.5)*4.84+0.22*(fan.z-0.5);
    float radius = 0.63+0.48*fan.x+0.084*strand.x;
    float z = cos(angle)*radius;
    float span = sin(angle)*radius*(1.0+0.25*z);
    float azimuth = (fan.y-0.5)*1.58+0.14*strand.z+0.23*sin(2.28*angle+e.age*4.6);
    float x = cos(azimuth)*span;
    float y = sin(azimuth)*span/1.22;
    z += (0.32*sin(e.seed+0.74)+0.26)*x;
    float3 p = float3(x-0.13*z*z,y,z);
    float3 at = p*1.72+float3(e.seed,e.age*1.9,-e.age*2.7);
    p += field(at)*0.071+field(at*3.1)*0.022;
    return e.centre+e.width*(e.reg.east*p.x+e.reg.north*p.y+e.reg.normal*p.z);
}

// A thin, torn sheet of reconnecting plasma links the legs to the arcade
// until expansion carries the rope away from the surface.
float3 wakePoint(Ejection e, float3 fan, float3 strand, float u)
{
    float side = fan.x < 0.5 ? -1.0 : 1.0;
    float s = u*(1.0-u);
    float3 start = e.reg.normal+e.reg.span*(e.reg.east*side*0.68+0.43*e.reg.north*(strand.x-0.5));
    float3 stop = e.centre+e.width*(e.reg.east*side*(0.30+0.60*fan.z)+e.reg.north*(fan.y-0.5));
    float3 at = float3(2.38*u-e.age*2.9,fan.y,e.seed+side+0.28*strand.z);
    float bend = (noise3(at)+noise3(at*3.1)*0.26)*0.67+side*(fan.z-0.5);
    return lerp(start,stop,u)+s*e.width*(e.reg.east*bend+e.reg.north*sin(e.seed+5.0*u));
}

[SkShader("vertex")]
Filament ropeVertex(uint id : SV_VertexID, uint instance : SV_InstanceID)
{
    uint sampleId = instance % sun.segments;
    uint nth = instance / sun.segments;
    uint slot = (sun.eventMap >> (2u*(nth % sun.liveEvents))) & 3u;
    uint strandId = nth / sun.liveEvents;
    uint line = strandId*sun.eventCount+slot;
    Ejection e = launch(slot);
    if (e.power <= 0.0)
    {
        Filament hidden = (Filament)0;
        hidden.position = float4(-2,-2,0,1);
        return hidden;
    }
    float3 fan = hash3(81.0+float((strandId/8u)%12u)+float(slot)*13.0);
    float3 strand = hash3(float(line)+833.0);
    float du = 1.0/float(sun.segments);
    float u = (float(sampleId)+0.5)*du;
    uint group = strandId % 8u;
    float t0 = float(sampleId)*du, t1 = float(sampleId+1u)*du;
    float3 coord = float3(u*5.2-e.age*(2.3+fan.x),fan.z*4.0+e.seed,strand.z);
    float knots = noise3(coord)+0.53*noise3(coord*2.53)+0.27*noise3(coord*5.3);
    float leg = abs(2.0*u-1.0);
    float tail = 1.0-smoothstep(0.63+0.25*fan.z,1.0,leg);
    float gas = e.power*tail*(0.14+0.84*strand.x)/(1.0+3.6*e.distance*e.distance);
    float hot = gas*(0.023+square(max(0.0,0.39+0.93*knots)));
    float cool = gas*saturate(0.71-knots);
    float width = e.width*(0.0026+0.0083*square(strand.y));
    if (group < 4u)
    {
        float3 a = ropePoint(e,fan,strand,t0);
        float3 b = ropePoint(e,fan,strand,t1);
        return splat(id,a,b,width,float3(hot,cool,0.0));
    }
    if (group < 7u)
    {
        float3 a = mantlePoint(e,fan,strand,t0);
        float3 b = mantlePoint(e,fan,strand,t1);
        return splat(id,a,b,width*0.78,float3(hot*0.28,0.0,0.0));
    }
    float3 a = wakePoint(e,fan,strand,t0);
    float3 b = wakePoint(e,fan,strand,t1);
    float wake = (1.0-smoothstep(0.27,0.54,e.age))*smoothstep(0.0,0.18,u)*(1.0-smoothstep(0.71,1.0,u));
    return splat(id,a,b,width,float3(0.74*hot*wake,0.0,0.0));
}

// Accumulate emissivity and optical depth independently. This is commutative
// even when two crossing sheets exchange depth as the star rotates.
[SkShader("fragment")]
float4 prominence(Filament v) : SV_Target
{
    float2 plane = unproject(v.position.xy);
    float r2 = dot(plane,plane);
    float edge = 2.0*pixelSize();
    float visibility = smoothstep(-edge,edge,r2+square(max(0.0,v.depthAlong.x))-1.0);
    float d2 = square(v.profile.x);
    float core = exp(-1.6*d2), sheath = exp(-0.15*d2);
    float hot = v.profile.y*(core+0.27*sheath);
    float cool = v.profile.z*(0.16*core+0.048*sheath);
    return float4(hot,cool,v.profile.w*(core+0.07*sheath),0)*(visibility*exp(-square(v.depthAlong.y)));
}

float3 compositePlasma(float3 light, float3 plasma, float r, float3 bb)
{
    float limb = smoothstep(0.86,1.02,r);
    float3 tint = lerp(float3(1.0,0.059,0.0007),float3(0.14,0.46,1.0),smoothstep(6100.0,9200.0,sun.kelvin));
    if (sun.dz > 0.5) tint = float3(0.45,1.0,0.27);
    float boost = sun.grade*(2.0-sun.grade);
    float flux = (plasma.x+plasma.z)*lerp(0.23,2.05,limb);
    float3 hot = lerp(bb*0.24,tint+float3(0,0.082,0.016)*min(3.4,flux+0.41*plasma.z),boost);
    return light*exp(-plasma.y) + hot*flux;
}

[SkShader("fragment")]
float4 disc(DiscVertex v) : SV_Target
{
    float px = pixelSize();
    float2 plane = unproject(v.position.xy);
    float r = length(plane);
    float z = sqrt(saturate(1.0-r*r));
    float mu = z/length(float3(plane.x,plane.y/polarRadius(),z));
    float cover = 1.0-smoothstep(-0.70*px,0.70*px,r-1.0);
    float3 light = 0.0;
    if (cover > 0.0)
    {
        float2 energy = photosphere(stellarFrame(float3(plane,z)),mu,px);
        light += cover*radiance(energy.x,energy.y,v.bb,mu);
    }
    float2 uv = v.position.xy/sun.size;
    // The landing page has no background stars.
    light += float3(0.00038,0.00058,0.0015)*(1.0-cover);
    float4 air = 0.0;
    if (sun.ejections > 0.0 || (sun.corona > 0.0 && r > 0.96)) air = sun.image.SampleLevel(sun.bilinear,uv,0.0);
    if (sun.corona > 0.0 && r > 0.96)
    {
        if (r < 1.32) air.y += innerCanopy(plane,r);
        Light scatter = Light(v.windLight)*Intensity(air.x)+Light(v.canopyLight)*Intensity(air.y);
        light += float3(scatter*Intensity(sun.corona*smoothstep(0.965,1.003,r)*exp(-air.w)));
        if (r < 1.12 && sun.spicules > 0.0)
        {
            float gas = sun.spicules*chromosphere(plane,r,px);
            light += sun.corona*radiance(2.1*gas/(1.9+gas),0.0,v.bb,0.78);
        }
    }
    if (sun.loops > 0.0 || sun.ejections > 0.0)
    {
        float3 plasma = sun.glow.SampleLevel(sun.bilinear,uv,0.0).xyz;
        plasma.x += air.z;
        if (any(plasma > 0.0)) light = compositePlasma(light,plasma,r,v.bb);
    }
    return float4(light,1.0);
}

[SkShader("vertex")]
FullscreenVarying screen(uint id : SV_VertexID) { return fullscreenVertex(id); }

[SkShader("fragment")]
float4 highlights(FullscreenVarying v) : SV_Target
{
    TextureSource src = TextureSource(sun.image,sun.bilinear);
    float3 light = downsample13Karis(src,v.uv*src.size).rgb;
    return float4(softThreshold(light,0.72,0.53),0.0);
}

[SkShader("fragment")]
float4 reduceLight(FullscreenVarying v) : SV_Target
{
    TextureSource src = TextureSource(sun.image,sun.bilinear);
    return downsample13(src,v.uv*src.size);
}

[SkShader("fragment")]
float4 spread(FullscreenVarying v) : SV_Target
{
    TextureSource src = TextureSource(sun.image,sun.bilinear);
    return upsampleTent(src,v.uv*src.size,1.25)*0.87;
}

float3 displayColor(FullscreenVarying v, bool extended)
{
    Light light = Light(sun.image.SampleLevel(sun.bilinear,v.uv,0.0).rgb);
    Light halo = Light(sun.glow.SampleLevel(sun.bilinear,v.uv,0.0).rgb);
    float3 hdr = float3((light+halo*Intensity(0.25*sun.bloom))*Intensity(sun.exposure));
    float3 film = 1.0-exp(-hdr);
    float3 mapped = saturate(lerp(hdr,film,sun.grade*(2.0-sun.grade)));
    if (extended)
    {
        // Recover highlights from the scene before the film curve flattens
        // them. Keep one gain for all channels, approaching 4x in linear light.
        float excess = max(luminance709(hdr)-0.72,0.0);
        mapped *= 1.0+3.0*excess/(3.0+excess);
    }
    float3 c = Srgb.encode(mapped);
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
    return c;
}

[SkShader("fragment")]
float4 display(FullscreenVarying v) : SV_Target
{
    return float4(saturate(dither(displayColor(v,false),v.position.xy)),1.0);
}

[SkShader("fragment")]
float4 displayHDR(FullscreenVarying v) : SV_Target
{
    // Extended sRGB on a float canvas needs neither 8-bit dither nor clipping.
    return float4(displayColor(v,true),1.0);
}
