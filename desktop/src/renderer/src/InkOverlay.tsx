import { useEffect, useRef } from 'react'

export function InkOverlay(): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    document.documentElement.classList.add('ink-html')
    document.body.classList.add('ink-body')
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const resize = (): void => {
      canvas.width = window.innerWidth
      canvas.height = window.innerHeight
    }
    resize()
    window.addEventListener('resize', resize)

    let drawing = false
    let last: { x: number; y: number } | null = null
    const down = (event: PointerEvent): void => {
      drawing = true
      last = { x: event.clientX, y: event.clientY }
    }
    const move = (event: PointerEvent): void => {
      if (!drawing || !last) return
      ctx.strokeStyle = 'rgba(255, 80, 80, 0.9)'
      ctx.lineWidth = 4
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(last.x, last.y)
      ctx.lineTo(event.clientX, event.clientY)
      ctx.stroke()
      last = { x: event.clientX, y: event.clientY }
    }
    const up = (): void => {
      drawing = false
      last = null
    }

    canvas.addEventListener('pointerdown', down)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)

    return () => {
      window.removeEventListener('resize', resize)
      canvas.removeEventListener('pointerdown', down)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.documentElement.classList.remove('ink-html')
      document.body.classList.remove('ink-body')
    }
  }, [])

  return (
    <div className="ink-root">
      <canvas ref={canvasRef} />
      <div className="ink-hint">
        涂鸦层级 · screenSaver · Esc×2 或 Companion「停止」退出
      </div>
    </div>
  )
}
