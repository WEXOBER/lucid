import Cocoa
import CoreGraphics

let args = CommandLine.arguments
guard args.count >= 2 else {
    fputs("Usage: generate_icon <output_png_path>\n", stderr)
    exit(1)
}
let outPath = args[1]

let size: CGFloat = 1024
let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
    data: nil,
    width: Int(size),
    height: Int(size),
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
    fputs("Failed to create CGContext\n", stderr)
    exit(1)
}

ctx.setAllowsAntialiasing(true)
ctx.setShouldAntialias(true)

// 1. Apple macOS Rounded Squircle Background (inset 64px to match macOS icon grid)
let pad: CGFloat = 64
let cardRect = CGRect(x: pad, y: pad, width: size - pad * 2, height: size - pad * 2)
let radius: CGFloat = 205
let squircle = CGPath(roundedRect: cardRect, cornerWidth: radius, cornerHeight: radius, transform: nil)

ctx.saveGState()
ctx.addPath(squircle)
ctx.clip()

// Deep obsidian midnight gradient
let bgColors = [
    CGColor(srgbRed: 0.08, green: 0.11, blue: 0.18, alpha: 1.0),
    CGColor(srgbRed: 0.04, green: 0.05, blue: 0.09, alpha: 1.0),
    CGColor(srgbRed: 0.02, green: 0.03, blue: 0.05, alpha: 1.0),
] as CFArray
if let bgGrad = CGGradient(colorsSpace: colorSpace, colors: bgColors, locations: [0.0, 0.55, 1.0]) {
    ctx.drawLinearGradient(
        bgGrad,
        start: CGPoint(x: size * 0.5, y: size - pad),
        end: CGPoint(x: size * 0.5, y: pad),
        options: []
    )
}

// Soft ambient cyan/emerald glow behind the glass bottle
let glowColors = [
    CGColor(srgbRed: 0.12, green: 0.68, blue: 0.98, alpha: 0.42),
    CGColor(srgbRed: 0.18, green: 0.82, blue: 0.42, alpha: 0.16),
    CGColor(srgbRed: 0.0, green: 0.0, blue: 0.0, alpha: 0.0),
] as CFArray
if let glowGrad = CGGradient(colorsSpace: colorSpace, colors: glowColors, locations: [0.0, 0.48, 1.0]) {
    ctx.drawRadialGradient(
        glowGrad,
        startCenter: CGPoint(x: size * 0.5, y: size * 0.44),
        startRadius: 20,
        endCenter: CGPoint(x: size * 0.5, y: size * 0.44),
        endRadius: 420,
        options: []
    )
}

// 2. Subtle Second Brain constellation lines & glowing dots near upper corners
let stars: [(CGFloat, CGFloat, CGFloat, CGColor)] = [
    (255, 765, 11, CGColor(srgbRed: 0.39, green: 0.82, blue: 1.0, alpha: 0.88)),
    (345, 825, 8,  CGColor(srgbRed: 0.75, green: 0.35, blue: 0.95, alpha: 0.85)),
    (745, 790, 12, CGColor(srgbRed: 0.19, green: 0.82, blue: 0.35, alpha: 0.9)),
    (675, 845, 7,  CGColor(srgbRed: 0.39, green: 0.82, blue: 1.0, alpha: 0.75)),
    (780, 680, 9,  CGColor(srgbRed: 0.04, green: 0.52, blue: 1.0, alpha: 0.8)),
]
ctx.setStrokeColor(CGColor(srgbRed: 0.45, green: 0.75, blue: 1.0, alpha: 0.25))
ctx.setLineWidth(3.5)
let pairs = [(0, 1), (2, 3), (2, 4), (1, 3)]
for (a, b) in pairs {
    ctx.beginPath()
    ctx.move(to: CGPoint(x: stars[a].0, y: stars[a].1))
    ctx.addLine(to: CGPoint(x: stars[b].0, y: stars[b].1))
    ctx.strokePath()
}
for (sx, sy, sr, scol) in stars {
    ctx.setFillColor(scol)
    ctx.fillEllipse(in: CGRect(x: sx - sr, y: sy - sr, width: sr * 2, height: sr * 2))
}

// 3. Glass Focus Bottle Silhouette (CoreGraphics y=0 is bottom!)
func makeBottlePath() -> CGPath {
    let p = CGMutablePath()
    p.move(to: CGPoint(x: 446, y: 748))
    p.addLine(to: CGPoint(x: 446, y: 668))
    p.addCurve(to: CGPoint(x: 344, y: 540), control1: CGPoint(x: 446, y: 626), control2: CGPoint(x: 344, y: 604))
    p.addLine(to: CGPoint(x: 344, y: 274))
    p.addCurve(to: CGPoint(x: 422, y: 196), control1: CGPoint(x: 344, y: 224), control2: CGPoint(x: 376, y: 196))
    p.addLine(to: CGPoint(x: 602, y: 196))
    p.addCurve(to: CGPoint(x: 680, y: 274), control1: CGPoint(x: 648, y: 196), control2: CGPoint(x: 680, y: 224))
    p.addLine(to: CGPoint(x: 680, y: 540))
    p.addCurve(to: CGPoint(x: 578, y: 668), control1: CGPoint(x: 680, y: 604), control2: CGPoint(x: 578, y: 626))
    p.addLine(to: CGPoint(x: 578, y: 748))
    p.closeSubpath()
    return p
}

let bottlePath = makeBottlePath()

// Subtle glass interior backing
ctx.saveGState()
ctx.addPath(bottlePath)
ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.06))
ctx.fillPath()
ctx.restoreGState()

// 4. Luminous Liquid Fill (~70% full inside bottle, clipped to bottle)
ctx.saveGState()
ctx.addPath(bottlePath)
ctx.clip()

let wavePath = CGMutablePath()
wavePath.move(to: CGPoint(x: 300, y: 515))
wavePath.addCurve(
    to: CGPoint(x: 520, y: 505),
    control1: CGPoint(x: 380, y: 548),
    control2: CGPoint(x: 450, y: 478)
)
wavePath.addCurve(
    to: CGPoint(x: 720, y: 522),
    control1: CGPoint(x: 590, y: 532),
    control2: CGPoint(x: 660, y: 548)
)
wavePath.addLine(to: CGPoint(x: 720, y: 180))
wavePath.addLine(to: CGPoint(x: 300, y: 180))
wavePath.closeSubpath()

ctx.addPath(wavePath)
ctx.clip()

let waterColors = [
    CGColor(srgbRed: 0.30, green: 0.90, blue: 0.62, alpha: 0.95),
    CGColor(srgbRed: 0.14, green: 0.72, blue: 0.98, alpha: 0.96),
    CGColor(srgbRed: 0.04, green: 0.48, blue: 0.98, alpha: 0.98),
] as CFArray
if let wGrad = CGGradient(colorsSpace: colorSpace, colors: waterColors, locations: [0.0, 0.45, 1.0]) {
    ctx.drawLinearGradient(
        wGrad,
        start: CGPoint(x: 512, y: 550),
        end: CGPoint(x: 512, y: 196),
        options: []
    )
}

// Rising glowing bubbles inside water
let bubbles: [(CGFloat, CGFloat, CGFloat, CGFloat)] = [
    (430, 315, 16, 0.38),
    (560, 360, 12, 0.34),
    (495, 425, 20, 0.28),
    (595, 275, 10, 0.35),
    (455, 250, 9,  0.30),
]
for (bx, by, br, ba) in bubbles {
    ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: ba))
    ctx.fillEllipse(in: CGRect(x: bx - br, y: by - br, width: br * 2, height: br * 2))
}
ctx.restoreGState()

// 5. Crisp Glass Rim & Specular Highlight Reflection
ctx.saveGState()
ctx.addPath(bottlePath)
ctx.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.48))
ctx.setLineWidth(11)
ctx.strokePath()
ctx.restoreGState()

// Left specular vertical glass highlight
let hiPath = CGMutablePath()
hiPath.move(to: CGPoint(x: 382, y: 525))
hiPath.addLine(to: CGPoint(x: 382, y: 280))
ctx.saveGState()
ctx.addPath(hiPath)
ctx.setLineCap(.round)
ctx.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.34))
ctx.setLineWidth(16)
ctx.strokePath()
ctx.restoreGState()

// Bottle Cap / Rim
let capRect = CGRect(x: 428, y: 744, width: 168, height: 34)
let capPath = CGPath(roundedRect: capRect, cornerWidth: 17, cornerHeight: 17, transform: nil)
ctx.addPath(capPath)
ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.22))
ctx.fillPath()
ctx.addPath(capPath)
ctx.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.5))
ctx.setLineWidth(6)
ctx.strokePath()

// Subtle outer squircle glass rim border
ctx.restoreGState()
ctx.addPath(squircle)
ctx.setStrokeColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.16))
ctx.setLineWidth(6)
ctx.strokePath()

guard let cgImage = ctx.makeImage() else {
    fputs("Failed to make CGImage\n", stderr)
    exit(1)
}

let rep = NSBitmapImageRep(cgImage: cgImage)
guard let pngData = rep.representation(using: .png, properties: [:]) else {
    fputs("Failed to encode PNG\n", stderr)
    exit(1)
}

do {
    try pngData.write(to: URL(fileURLWithPath: outPath))
} catch {
    fputs("Failed to write PNG: \(error)\n", stderr)
    exit(1)
}
