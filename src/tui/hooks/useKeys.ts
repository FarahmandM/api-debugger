import { useEffect, useRef } from 'react';
import { useStdin } from 'ink';
import { createKeyReader, Key } from '../keys.js';

/**
 * Like Ink's useInput, but understands function keys, Home/End and pastes.
 * Ink's own Ctrl+C handling stays in place.
 */
export function useKeys(handler: (key: Key) => void, isActive = true): void {
  const { setRawMode, internal_eventEmitter } = useStdin() as ReturnType<typeof useStdin> & {
    internal_eventEmitter?: NodeJS.EventEmitter;
  };
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!isActive) return;
    setRawMode(true);
    return () => setRawMode(false);
  }, [isActive, setRawMode]);

  useEffect(() => {
    if (!isActive || !internal_eventEmitter) return;
    const read = createKeyReader();
    const onInput = (data: string | Buffer) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      if (text === '\x03') return; // Ctrl+C is handled by Ink
      for (const key of read(text)) handlerRef.current(key);
    };
    internal_eventEmitter.on('input', onInput);
    return () => {
      internal_eventEmitter.removeListener('input', onInput);
    };
  }, [isActive, internal_eventEmitter]);
}
