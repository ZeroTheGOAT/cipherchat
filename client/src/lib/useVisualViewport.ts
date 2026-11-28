import { useLayoutEffect, useState } from 'react';

export function useVisualViewport(enabled = true) {
  const [viewport, setViewport] = useState<{ height: number; top: number }>();

  useLayoutEffect(() => {
    const visualViewport = window.visualViewport;
    if (!enabled || !visualViewport) return;
    const update = () => {
      if (visualViewport.scale !== 1) return;
      const height = visualViewport.height;
      const top = visualViewport.offsetTop;
      setViewport((previous) => previous?.height === height && previous.top === top ? previous : { height, top });
    };
    update();
    visualViewport.addEventListener('resize', update);
    visualViewport.addEventListener('scroll', update);
    return () => {
      visualViewport.removeEventListener('resize', update);
      visualViewport.removeEventListener('scroll', update);
    };
  }, [enabled]);

  return viewport;
}
