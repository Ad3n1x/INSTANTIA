export interface WebGLCompositor {
  canvas: HTMLCanvasElement
  draw: (source: HTMLCanvasElement, timestamp: number) => void
  dispose: () => void
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Could not create WebGL shader')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || 'WebGL shader compilation failed'
    gl.deleteShader(shader)
    throw new Error(message)
  }
  return shader
}

/**
 * GPU camera compositing for the existing Canvas scene rasterizer.
 * This is WebGL, not a claim of WebGPU or hardware acceleration: browsers may
 * transparently use a software WebGL implementation. Null means Canvas fallback.
 */
export function createWebGLCompositor(width: number, height: number): WebGLCompositor | null {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  let gl: WebGLRenderingContext | null
  try {
    gl = canvas.getContext('webgl', {
      alpha: false, antialias: false, preserveDrawingBuffer: true,
    }) as WebGLRenderingContext | null
  } catch {
    return null
  }
  if (!gl) return null

  let program: WebGLProgram | null = null
  let buffer: WebGLBuffer | null = null
  let texture: WebGLTexture | null = null
  try {
    const vertex = compileShader(gl, gl.VERTEX_SHADER, `
      attribute vec2 a_position;
      varying vec2 v_uv;
      void main() {
        v_uv = vec2(a_position.x * 0.5 + 0.5, a_position.y * 0.5 + 0.5);
        gl_Position = vec4(a_position, 0.0, 1.0);
      }
    `)
    const fragment = compileShader(gl, gl.FRAGMENT_SHADER, `
      precision mediump float;
      varying vec2 v_uv;
      uniform sampler2D u_texture;
      uniform float u_zoom;
      uniform vec2 u_offset;
      void main() {
        vec2 centered = v_uv - 0.5;
        vec2 uv = centered / u_zoom + 0.5 + u_offset;
        vec3 color = texture2D(u_texture, uv).rgb;
        float vignette = 1.0 - smoothstep(0.28, 0.82, length(centered));
        color *= mix(0.82, 1.0, vignette);
        gl_FragColor = vec4(color, 1.0);
      }
    `)
    program = gl.createProgram()
    if (!program) throw new Error('Could not create WebGL program')
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'WebGL program link failed')
    }
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    gl.useProgram(program)

    buffer = gl.createBuffer()
    if (!buffer) throw new Error('Could not create WebGL vertex buffer')
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1,
    ]), gl.STATIC_DRAW)
    const position = gl.getAttribLocation(program, 'a_position')
    gl.enableVertexAttribArray(position)
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)

    texture = gl.createTexture()
    if (!texture) throw new Error('Could not create WebGL texture')
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1)
    gl.uniform1i(gl.getUniformLocation(program, 'u_texture'), 0)
    gl.viewport(0, 0, width, height)

    return {
      canvas,
      draw(source, timestamp) {
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
        // A small real camera move; the CPU rasterizer remains the source of
        // all text and imagery, so this does not disguise a CPU-only renderer.
        const zoom = 1 + 0.025 * (0.5 + 0.5 * Math.sin(timestamp * 0.7))
        gl.uniform1f(gl.getUniformLocation(program!, 'u_zoom'), zoom)
        gl.uniform2f(
          gl.getUniformLocation(program!, 'u_offset'),
          Math.sin(timestamp * 0.31) * 0.002,
          Math.cos(timestamp * 0.27) * 0.002,
        )
        gl.drawArrays(gl.TRIANGLES, 0, 6)
      },
      dispose() {
        if (texture) gl.deleteTexture(texture)
        if (buffer) gl.deleteBuffer(buffer)
        if (program) gl.deleteProgram(program)
      },
    }
  } catch {
    if (texture) gl.deleteTexture(texture)
    if (buffer) gl.deleteBuffer(buffer)
    if (program) gl.deleteProgram(program)
    return null
  }
}
