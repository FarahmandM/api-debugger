import { create } from 'zustand';
import { LogData } from '../core/types.js';

type FocusPane = 'left' | 'right';

interface AppState {
  focusPane: FocusPane;
  selectedRequest: LogData | null;
  history: LogData[];
  
  // Actions
  setFocus: (pane: FocusPane) => void;
  selectRequest: (req: LogData) => void;
  addToHistory: (req: LogData) => void;
}

export const useAppStore = create<AppState>((set) => ({
  focusPane: 'left',
  selectedRequest: null,
  history: [],
  
  setFocus: (pane) => set({ focusPane: pane }),
  selectRequest: (req) => set({ selectedRequest: req, focusPane: 'right' }),
  addToHistory: (req) => set((state) => ({ history: [req, ...state.history] })),
}));