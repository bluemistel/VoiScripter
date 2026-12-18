import { useState, useEffect } from 'react';
import { DataManagementHook } from './useDataManagement';
import type { StoryPanelAnchor } from '@/utils/storySegmentSelection';

// フキダシの見た目テーマ
// フキダシのデザイン。旧「クラシック」は「ポップ」に統合した（保存値 'classic' は 'pop' として読み込む）
export type BubbleTheme = 'pop' | 'cinema' | 'chat';

export interface SettingsHook {
  saveDirectory: string;
  setSaveDirectory: (directory: string) => void;
  handleSaveDirectoryChange: (directory: string) => Promise<void>;
  moveDataBetweenStorage: (fromStorage: 'localStorage' | 'file', toStorage: 'localStorage' | 'file') => Promise<void>;
  enterOnlyBlockAdd: boolean;
  setEnterOnlyBlockAdd: (enabled: boolean) => void;
  handleEnterOnlyBlockAddChange: (enabled: boolean) => void;
  addBlockSpeakerPicker: boolean;
  handleAddBlockSpeakerPickerChange: (enabled: boolean) => void;
  reverseToolbarOrder: boolean;
  setReverseToolbarOrder: (enabled: boolean) => void;
  handleReverseToolbarOrderChange: (enabled: boolean) => void;
  fontSize: number;
  setFontSize: (size: number) => void;
  handleFontSizeChange: (size: number) => void;
  simpleMode: boolean;
  setSimpleMode: (enabled: boolean) => void;
  handleSimpleModeChange: (enabled: boolean) => void;
  bubbleTheme: BubbleTheme;
  handleBubbleThemeChange: (theme: BubbleTheme) => void;
  stagePanelEnabled: boolean;
  handleStagePanelEnabledChange: (enabled: boolean) => void;
  stagePanelSide: 'left' | 'right';
  handleStagePanelSideChange: (side: 'left' | 'right') => void;
  /** ストーリーパネルの表示枠の位置（上・中・下） */
  storyPanelAnchor: StoryPanelAnchor;
  handleStoryPanelAnchorChange: (anchor: StoryPanelAnchor) => void;
}

export const useSettings = (dataManagement: DataManagementHook): SettingsHook => {
  // saveDirectoryはdataManagementから取得
  const { saveDirectory, setSaveDirectory } = dataManagement;
  const [enterOnlyBlockAdd, setEnterOnlyBlockAdd] = useState<boolean>(false);
  const [addBlockSpeakerPicker, setAddBlockSpeakerPicker] = useState<boolean>(false);
  const [reverseToolbarOrder, setReverseToolbarOrder] = useState<boolean>(false);
  const [fontSize, setFontSize] = useState<number>(16);
  const [simpleMode, setSimpleMode] = useState<boolean>(false);
  const [bubbleTheme, setBubbleTheme] = useState<BubbleTheme>('pop');
  const [stagePanelEnabled, setStagePanelEnabled] = useState<boolean>(false);
  const [stagePanelSide, setStagePanelSide] = useState<'left' | 'right'>('right');
  const [storyPanelAnchor, setStoryPanelAnchor] = useState<StoryPanelAnchor>('middle');

  // 初回マウント時に設定を読み込み
  useEffect(() => {
    const loadSettings = async () => {
      if (typeof window !== 'undefined') {
        const savedValue = await dataManagement.loadData('voiscripter_enterOnlyBlockAdd');
        if (savedValue !== null) {
          setEnterOnlyBlockAdd(savedValue === 'true');
        }
        const savedSpeakerPicker = await dataManagement.loadData('voiscripter_addBlockSpeakerPicker');
        if (savedSpeakerPicker !== null) {
          setAddBlockSpeakerPicker(savedSpeakerPicker === 'true');
        }
        const savedToolbarOrder = await dataManagement.loadData('voiscripter_reverseToolbarOrder');
        if (savedToolbarOrder !== null) {
          setReverseToolbarOrder(savedToolbarOrder === 'true');
        }
        const savedFontSize = await dataManagement.loadData('voiscripter_fontSize');
        if (savedFontSize !== null) {
          const parsed = parseInt(savedFontSize, 10);
          if (!isNaN(parsed)) {
            setFontSize(parsed);
            document.documentElement.style.setProperty('--editor-font-size', `${parsed}px`);
          }
        }
        const savedSimpleMode = await dataManagement.loadData('voiscripter_simpleMode');
        if (savedSimpleMode !== null) {
          setSimpleMode(savedSimpleMode === 'true');
        }
        const savedBubbleTheme = await dataManagement.loadData('voiscripter_bubbleTheme');
        if (savedBubbleTheme === 'classic') {
          setBubbleTheme('pop');
        } else if (savedBubbleTheme === 'pop' || savedBubbleTheme === 'cinema' || savedBubbleTheme === 'chat') {
          setBubbleTheme(savedBubbleTheme);
        }
        const savedStageEnabled = await dataManagement.loadData('voiscripter_stagePanelEnabled');
        if (savedStageEnabled !== null) {
          setStagePanelEnabled(savedStageEnabled === 'true');
        }
        const savedStageSide = await dataManagement.loadData('voiscripter_stagePanelSide');
        if (savedStageSide === 'left' || savedStageSide === 'right') {
          setStagePanelSide(savedStageSide);
        }
        const savedStoryPanelAnchor = await dataManagement.loadData('voiscripter_storyPanelAnchor');
        if (savedStoryPanelAnchor === 'top' || savedStoryPanelAnchor === 'middle' || savedStoryPanelAnchor === 'bottom') {
          setStoryPanelAnchor(savedStoryPanelAnchor);
        }
      }
    };
    loadSettings();
  }, [dataManagement]);

  // Enter入力のみでブロック追加の設定変更
  const handleEnterOnlyBlockAddChange = (enabled: boolean) => {
    setEnterOnlyBlockAdd(enabled);
    dataManagement.saveData('voiscripter_enterOnlyBlockAdd', enabled.toString());
  };

  // ブロック追加前に話者選択ピッカーを表示するモードの設定変更
  const handleAddBlockSpeakerPickerChange = (enabled: boolean) => {
    setAddBlockSpeakerPicker(enabled);
    dataManagement.saveData('voiscripter_addBlockSpeakerPicker', enabled.toString());
  };

  const handleReverseToolbarOrderChange = (enabled: boolean) => {
    setReverseToolbarOrder(enabled);
    dataManagement.saveData('voiscripter_reverseToolbarOrder', enabled.toString());
  };

  const handleFontSizeChange = (size: number) => {
    setFontSize(size);
    document.documentElement.style.setProperty('--editor-font-size', `${size}px`);
    dataManagement.saveData('voiscripter_fontSize', size.toString());
  };

  const handleSimpleModeChange = (enabled: boolean) => {
    setSimpleMode(enabled);
    dataManagement.saveData('voiscripter_simpleMode', enabled.toString());
  };

  const handleBubbleThemeChange = (theme: BubbleTheme) => {
    setBubbleTheme(theme);
    dataManagement.saveData('voiscripter_bubbleTheme', theme);
  };

  const handleStagePanelEnabledChange = (enabled: boolean) => {
    setStagePanelEnabled(enabled);
    dataManagement.saveData('voiscripter_stagePanelEnabled', enabled.toString());
  };

  const handleStagePanelSideChange = (side: 'left' | 'right') => {
    setStagePanelSide(side);
    dataManagement.saveData('voiscripter_stagePanelSide', side);
  };

  // ストーリーパネルの表示枠の位置
  const handleStoryPanelAnchorChange = (anchor: StoryPanelAnchor) => {
    setStoryPanelAnchor(anchor);
    dataManagement.saveData('voiscripter_storyPanelAnchor', anchor);
  };

  // データ保存先変更
  const handleSaveDirectoryChange = async (directory: string) => {
    const previousDirectory = saveDirectory;
    setSaveDirectory(directory);
    
    // 設定を保存
    if (window.electronAPI) {
      try {
        await window.electronAPI.saveSettings({ saveDirectory: directory });
      } catch (error) {
        console.error('設定保存エラー:', error);
      }
    } else {
      dataManagement.saveData('voiscripter_saveDirectory', directory);
    }
    
    // 保存先が変更された場合、既存データを移動
    if (directory !== '' && previousDirectory === '') {
      // localStorageからファイルに移動
      await moveDataBetweenStorage('localStorage', 'file');
    } else if (directory === '' && previousDirectory !== '') {
      // ファイルからlocalStorageに移動
      await moveDataBetweenStorage('file', 'localStorage');
    }
  };

  // データの移動処理（localStorage ↔ ファイル）
  const moveDataBetweenStorage = async (
    fromStorage: 'localStorage' | 'file',
    toStorage: 'localStorage' | 'file'
  ) => {
    try {
      if (fromStorage === 'localStorage' && toStorage === 'file') {
        // localStorageからファイルに移動
        const keys = Object.keys(localStorage).filter(k => k.startsWith('voiscripter_'));
        
        for (const key of keys) {
          const data = localStorage.getItem(key);
          if (data) {
            await dataManagement.saveData(key, data);
            //console.log(`データ移動成功: ${key}`);
          }
        }
        
        //console.log(`${keys.length}個のデータをlocalStorageからファイルに移動しました`);
      } else if (fromStorage === 'file' && toStorage === 'localStorage') {
        // ファイルからlocalStorageに移動
        const keys = await dataManagement.listDataKeys() || [];
        
        for (const key of keys) {
          const data = await dataManagement.loadData(key);
          if (data) {
            localStorage.setItem(key, data);
            //console.log(`データ読み込み成功: ${key}`);
          }
        }
        
        //console.log(`${keys.length}個のデータをファイルからlocalStorageに移動しました`);
      }
    } catch (error) {
      console.error('データ移動処理エラー:', error);
      throw new Error('データの移動に失敗しました');
    }
  };

  return {
    saveDirectory,
    setSaveDirectory,
    handleSaveDirectoryChange,
    moveDataBetweenStorage,
    enterOnlyBlockAdd,
    setEnterOnlyBlockAdd,
    handleEnterOnlyBlockAddChange,
    addBlockSpeakerPicker,
    handleAddBlockSpeakerPickerChange,
    reverseToolbarOrder,
    setReverseToolbarOrder,
    handleReverseToolbarOrderChange,
    fontSize,
    setFontSize,
    handleFontSizeChange,
    simpleMode,
    setSimpleMode,
    handleSimpleModeChange,
    bubbleTheme,
    handleBubbleThemeChange,
    stagePanelEnabled,
    handleStagePanelEnabledChange,
    stagePanelSide,
    handleStagePanelSideChange,
    storyPanelAnchor,
    handleStoryPanelAnchorChange
  };
};
