#!/bin/bash

mkdir -p assets

# Create a simple purple circle icon using Python
python3 << 'PYEOF'
import struct, zlib, math

def create_png(width, height, pixels):
    def write_chunk(chunk_type, data):
        c = chunk_type + data
        return struct.pack('>I', len(data)) + c + struct.pack('>I', zlib.crc32(c) & 0xFFFFFFFF)
    
    signature = b'\x89PNG\r\n\x1a\n'
    ihdr = write_chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
    
    raw = b''
    for y in range(height):
        raw += b'\x00'
        for x in range(width):
            r, g, b = pixels[y][x]
            raw += bytes([r, g, b])
    
    compressed = zlib.compress(raw)
    idat = write_chunk(b'IDAT', compressed)
    iend = write_chunk(b'IEND', b'')
    
    return signature + ihdr + idat + iend

def make_icon(size, r_color, g_color, b_color, filename):
    pixels = []
    cx, cy = size // 2, size // 2
    radius = size // 2 - 2
    for y in range(size):
        row = []
        for x in range(size):
            dist = math.sqrt((x - cx)**2 + (y - cy)**2)
            if dist <= radius:
                row.append((r_color, g_color, b_color))
            else:
                row.append((255, 255, 255))
        pixels.append(row)
    
    with open(filename, 'wb') as f:
        f.write(create_png(size, size, pixels))
    print(f"Created {filename}")

# Main app icon - purple
make_icon(512, 108, 71, 255, 'assets/icon.png')

# Tray icons - 32x32
make_icon(32, 34, 197, 94,  'assets/tray-connected.png')     # green
make_icon(32, 245, 158, 11, 'assets/tray-connecting.png')    # amber
make_icon(32, 156, 163, 175,'assets/tray-disconnected.png')  # gray

print("All icons created!")
PYEOF
