#!/bin/sh
# Test stand-in for winston-grabber: "-s center -n 1 <file>" writes a 1920x720 RGBA picture that changes each call.
out="$5"
n=$(cat "$(dirname "$out")/.n" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "$(dirname "$out")/.n"
node -e "const b=Buffer.alloc(1920*720*4);for(let i=0;i<b.length;i+=4){const x=(i/4)%1920,y=Math.floor(i/4/1920);b[i]=(x+$n*40)&255;b[i+1]=y&255;b[i+2]=128;b[i+3]=255;}require('fs').writeFileSync('$out',b)"
