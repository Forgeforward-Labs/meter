import { useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'

/**
 * "Full orbit" token field: thousands of points ride tilted elliptical orbits
 * around a channel ring. Warm points are metered tokens (yellow), a few mint
 * points travel the other way as signed commitments. All motion is computed in
 * the vertex shader, so the CPU does almost nothing per frame.
 */

const COUNT = 5200

const vertex = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;
  attribute vec4 aOrbit;   // radiusA, radiusB, speed, phase
  attribute vec3 aTilt;    // tiltX, tiltZ, size
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;

  mat3 rotX(float a){ float c=cos(a), s=sin(a); return mat3(1.,0.,0., 0.,c,-s, 0.,s,c); }
  mat3 rotZ(float a){ float c=cos(a), s=sin(a); return mat3(c,-s,0., s,c,0., 0.,0.,1.); }

  void main() {
    float ang = aOrbit.w + uTime * aOrbit.z;
    vec3 p = vec3(cos(ang) * aOrbit.x, 0.0, sin(ang) * aOrbit.y);
    p = rotZ(aTilt.y) * rotX(aTilt.x) * p;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aTilt.z * uPixelRatio * (26.0 / -mv.z);
    // fade points behind the ring and far away
    vAlpha = smoothstep(15.0, 3.0, -mv.z) * (0.6 + 0.4 * sin(ang * 3.0 + aOrbit.w));
    vColor = aColor;
  }
`

const fragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    float a = smoothstep(0.5, 0.0, d);
    gl_FragColor = vec4(vColor, a * a * vAlpha * 0.9);
  }
`

function Field({ reduced }: { reduced: boolean }) {
  const ref = useRef<THREE.Points>(null)
  const group = useRef<THREE.Group>(null)
  const { gl, pointer } = useThree()

  const { geometry, material } = useMemo(() => {
    const g = new THREE.BufferGeometry()
    const pos = new Float32Array(COUNT * 3)
    const orbit = new Float32Array(COUNT * 4)
    const tilt = new Float32Array(COUNT * 3)
    const color = new Float32Array(COUNT * 3)
    const warm = new THREE.Color('#ffd23f')
    const mint = new THREE.Color('#7fe3c6')
    const dust = new THREE.Color('#d9d4c7')
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let i = 0; i < COUNT; i++) {
      const band = rnd()
      const r = 1.7 + Math.pow(rnd(), 1.4) * 3.6
      orbit[i * 4] = r
      orbit[i * 4 + 1] = r * (0.82 + rnd() * 0.18)
      const isMint = band < 0.05
      const dir = isMint ? -1 : 1
      orbit[i * 4 + 2] = dir * (0.05 + (1 / r) * 0.35 + rnd() * 0.04)
      orbit[i * 4 + 3] = rnd() * Math.PI * 2
      tilt[i * 3] = 1.15 + (rnd() - 0.5) * 0.28
      tilt[i * 3 + 1] = -0.32 + (rnd() - 0.5) * 0.22
      tilt[i * 3 + 2] = isMint ? 2.6 : band < 0.22 ? 2.1 : 1.1 + rnd() * 0.8
      const c = isMint ? mint : band < 0.22 ? warm : dust
      color[i * 3] = c.r
      color[i * 3 + 1] = c.g
      color[i * 3 + 2] = c.b
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('aOrbit', new THREE.BufferAttribute(orbit, 4))
    g.setAttribute('aTilt', new THREE.BufferAttribute(tilt, 3))
    g.setAttribute('aColor', new THREE.BufferAttribute(color, 3))
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10)
    const m = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 12 },
        uPixelRatio: { value: Math.min(gl.getPixelRatio(), 2) },
      },
    })
    return { geometry: g, material: m }
  }, [gl])

  useEffect(() => () => { geometry.dispose(); material.dispose() }, [geometry, material])

  useFrame((_, dt) => {
    if (!reduced) material.uniforms.uTime.value += Math.min(dt, 0.05)
    if (group.current) {
      group.current.rotation.y += (pointer.x * 0.25 - group.current.rotation.y) * 0.04
      group.current.rotation.x += (-pointer.y * 0.12 - group.current.rotation.x) * 0.04
    }
  })

  return (
    <group ref={group}>
      <points ref={ref} geometry={geometry} material={material} />
      {/* the channel: a thin bright ring the orbits wrap around */}
      <mesh rotation={[1.15, 0, -0.32]}>
        <torusGeometry args={[1.55, 0.006, 8, 160]} />
        <meshBasicMaterial color="#ffd23f" transparent opacity={0.85} />
      </mesh>
      <mesh rotation={[1.15, 0, -0.32]}>
        <torusGeometry args={[1.55, 0.05, 8, 160]} />
        <meshBasicMaterial color="#ffd23f" transparent opacity={0.06} />
      </mesh>
    </group>
  )
}

function Placed({ reduced }: { reduced: boolean }) {
  const { viewport } = useThree()
  const narrow = viewport.aspect < 1
  return (
    <group position={narrow ? [0.8, 3.4, -3] : [2.7, -0.75, 0]} scale={narrow ? 0.85 : 1}>
      <Field reduced={reduced} />
    </group>
  )
}

export default function HeroScene({ reduced }: { reduced: boolean }) {
  const wrap = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(true)

  // pause the render loop when the hero is off-screen
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0 })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <div ref={wrap} className="absolute inset-0" aria-hidden>
      <Canvas
        dpr={[1, 2]}
        frameloop={reduced ? 'demand' : visible ? 'always' : 'never'}
        camera={{ position: [0.6, 0.4, 7.2], fov: 42 }}
        gl={{ antialias: false, alpha: true, powerPreference: 'high-performance' }}
      >
        <Placed reduced={reduced} />
      </Canvas>
    </div>
  )
}
