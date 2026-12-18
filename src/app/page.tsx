'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Header from '@/components/Header';
import ScriptEditor from '@/components/ScriptEditor';
import Settings from '@/components/Settings';
import ProjectDialog from '@/components/ProjectDialog';
import CSVExportDialog from '@/components/CSVExportDialog';
import CharacterManager from '@/components/CharacterManager';
import SearchDialog, { SearchResult } from '@/components/SearchDialog';
import ScriptViewDialog from '@/components/ScriptViewDialog';
import StagePanel from '@/components/StagePanel';
import DataSyncDialog from '@/components/DataSyncDialog';
import UpdateDialog from '@/components/UpdateDialog';
import DialogFrame from '@/components/common/DialogFrame';
import { buttonClass } from '@/components/common/Button';
import { CheckCircleIcon, ExclamationTriangleIcon, InformationCircleIcon } from '@heroicons/react/24/outline';
import ProjectExplorer from '@/components/ProjectExplorer/ProjectExplorer';
import { Project, Character, ScriptBlock } from '@/types';
import { buildEmptyScript } from '@/utils/scriptDefaults';
import { createScriptBlock } from '@/utils/blockFactory';
import { collectFolderContents } from '@/utils/explorerTree';
import { buildSyncProjectPayload } from '@/utils/storyPanelAssets';
import { migrateLegacyStoryPanelAssets } from '@/utils/storyPanelAssets';
import { buildCharacterSyncPayload, restoreCharactersFromSyncPayload, LightweightCharacterSyncPayload } from '@/utils/characterSync';

// カスタムフックのインポート
import { useDataManagement } from '@/hooks/useDataManagement';
import { useProjectManagement } from '@/hooks/useProjectManagement';
import type { ProjectManagementHook } from '@/hooks/useProjectManagement';
import { useExportImport } from '@/hooks/useExportImport';
import { useCharacterManagement } from '@/hooks/useCharacterManagement';
import { useUndoRedo } from '@/hooks/useUndoRedo';
import { useTheme } from '@/hooks/useTheme';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useBlockOperations } from '@/hooks/useBlockOperations';
import { useScriptManagement } from '@/hooks/useScriptManagement';
import { useSettings } from '@/hooks/useSettings';
import { useAppUpdate } from '@/hooks/useAppUpdate';
import { useShortcutConfig } from '@/hooks/useShortcutConfig';
import { useUIState } from '@/hooks/useUIState';
import { useDataProcessing } from '@/hooks/useDataProcessing';
import { useDataSync } from '@/hooks/useDataSync';
import { useProjectExplorer } from '@/hooks/useProjectExplorer';

export default function Home() {
  // テキストエリアref配列（ScriptEditorとuseKeyboardShortcutsで共有）
  const textareaRefs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const setIsUndoRedoOperationRef = useRef<((isUndoRedo: boolean) => void) | null>(null);
  const setIsCtrlEnterBlockRef = useRef<((isCtrlEnter: boolean) => void) | null>(null);
  const requestSpeakerPickerRef = useRef<((mode: 'append' | 'insertBelow', anchorIndex: number) => void) | null>(null);
  const storyAssetMigrationDoneRef = useRef(false);
  const updateCheckDoneRef = useRef(false);
  const sceneSelectionMemoryRef = useRef<Record<string, string[]>>({});
  const [isDraggingBlocks, setIsDraggingBlocks] = useState(false);
  const draggingBlockIdsRef = useRef<string[]>([]);
  const [blockDropTargetSceneId, setBlockDropTargetSceneId] = useState<string | null>(null);
  const blockDropHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blockDropPrevSceneIdRef = useRef<string | null>(null);
  const projectRef = useRef<Project | null>(null);
  const selectedSceneIdRef = useRef<string | null>(null);

  // ローディング状態
  const [isLoading, setIsLoading] = useState(true);
  // 立ち絵ステージ用: フォーカス中のブロックID
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [syncSession, setSyncSession] = useState<{ uuid: string; password: string } | null>(null);
  const { syncToCloud } = useDataSync();

  // カスタムフックの初期化
  const dataManagement = useDataManagement();
  const dataProcessing = useDataProcessing(dataManagement);
  
  // UI状態管理フック
  const uiState = useUIState();
  const {
    isProjectDialogOpen,
    setIsProjectDialogOpen,
    notification,
    showNotification,
    selectedBlockIds,
    setSelectedBlockIds,
    isSearchDialogOpen,
    setIsSearchDialogOpen,
    searchResults,
    setSearchResults,
    currentSearchResultIndex,
    setCurrentSearchResultIndex,
    searchHistory,
    setSearchHistory
  } = uiState;
  
  // プロジェクト管理フック
  // 明示的に型注釈を付けることで、戻り値型の推論サイクル（TS7022: 初期化子内での間接参照）を防ぐ。
  // これがないと一部の環境で projectManagement が暗黙的に any となり、project 由来のコールバック引数が
  // すべて暗黙 any 扱い（TS7006）になる波及エラーが発生する。
  const projectManagement: ProjectManagementHook = useProjectManagement(dataManagement, showNotification);
  const {
    project,
    setProject,
    projectId,
    setProjectId,
    selectedSceneId,
    setSelectedSceneId,
    projectList,
    setProjectList,
    handleCreateProject
  } = projectManagement;

  // プロジェクトエクスプローラーのツリーメタデータ管理フック
  const projectExplorer = useProjectExplorer(dataManagement, projectManagement.projectList);

  // プロジェクト切り替え（ヘッダー・エクスプローラー共通）
  const handleSelectProject = (id: string) => {
    setProjectId(id);
    // 最後に開いたプロジェクトを保存（読み込みは既存のuseEffectで実行される）
    dataManagement.saveData('voiscripter_lastProject', id);
  };

  // クロスシーンDnD用: クロージャから最新値を参照するためのref同期
  // （描画中にrefへ書き込まないよう、描画の確定後に反映する。参照するのはドラッグ中のタイマー処理だけ）
  useEffect(() => {
    projectRef.current = project;
    selectedSceneIdRef.current = selectedSceneId;
  });

  // ローディング状態の管理：データ管理とプロジェクトの初期化が完了するまで待つ
  useEffect(() => {
    if (dataManagement.isInitialized && project && projectList !== null) {
      // プロジェクトが初期化され、プロジェクトリストも取得済みの場合
      // 少し待ってからローディングを解除（データ読み込み完了を確認）
      const timer = setTimeout(() => {
        setIsLoading(false);
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [dataManagement.isInitialized, project, projectList]);
    
  // キャラクター管理フック
  const characterManagement = useCharacterManagement(
    dataManagement,
    showNotification,
    setProject,
    selectedSceneId,
    projectList || []
  );
  
  const {
    characters,
    setCharacters,
    groups,
    setGroups,
    handleAddCharacter,
    handleUpdateCharacter,
    handleDeleteCharacter,
    handleAddGroup,
    handleDeleteGroup,
    handleReorderCharacters,
    handleReorderGroups,
    handleImportCharacterCSV,
    getCharacterProjectStates,
    saveCharacterProjectStates
  } = characterManagement;
  
  // エクスポート・インポートフック
  const exportImport = useExportImport(
    project,
    characters,
    groups,
    selectedBlockIds,
    selectedSceneId,
    dataManagement,
    showNotification,
    setProject,
    setProjectId,
    projectManagement.setProjectList,
    setSelectedSceneId,
    setCharacters,
    setGroups
  );

  // Undo/Redoフック
  const undoRedo = useUndoRedo(projectId, dataManagement);

  const applyHistoryResult = useCallback((result: { project: Project; selectedSceneId: string | null } | null) => {
    if (!result) return;
    if (setIsUndoRedoOperationRef.current) {
      setIsUndoRedoOperationRef.current(true);
    }
    setProject(result.project);
    setSelectedSceneId(result.selectedSceneId);
    setTimeout(() => {
      undoRedo.isUndoRedoOperation.current = false;
      // ScriptEditor側のフラグもリセット（ブロック数が変わらないアンドゥ時にuseEffectが発火しないため）
      if (setIsUndoRedoOperationRef.current) {
        setIsUndoRedoOperationRef.current(false);
      }
    }, 100);
  }, [setProject, setSelectedSceneId, undoRedo.isUndoRedoOperation]);

  const handleUndoAction = useCallback(() => {
    if (!undoRedo.canUndo) return;
    const result = undoRedo.undo();
    applyHistoryResult(result);
  }, [undoRedo, applyHistoryResult]);

  const handleRedoAction = useCallback(() => {
    if (!undoRedo.canRedo) return;
    const result = undoRedo.redo();
    applyHistoryResult(result);
  }, [undoRedo, applyHistoryResult]);

  // テーマフック
  const theme = useTheme();

  // ブロック操作フック
  const blockOperations = useBlockOperations();

  // スクリプト管理フック
  const scriptManagement = useScriptManagement();

  // 設定フック
  const settings = useSettings(dataManagement);
  const appUpdate = useAppUpdate(dataManagement);
  const shortcutConfig = useShortcutConfig();

  // アップデート確認は起動時の1回のみ（GitHub APIのレート制限を無駄に消費しないため）
  useEffect(() => {
    if (!dataManagement.isInitialized || updateCheckDoneRef.current) return;
    updateCheckDoneRef.current = true;
    appUpdate.checkForUpdates({ openDialogIfNeeded: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataManagement.isInitialized]);

  useEffect(() => {
    if (!dataManagement.isInitialized || storyAssetMigrationDoneRef.current) return;
    storyAssetMigrationDoneRef.current = true;
    void migrateLegacyStoryPanelAssets();
  }, [dataManagement.isInitialized]);

  // selectedSceneIdの自動初期化
  useEffect(() => {
    if (!selectedSceneId && project.scenes.length > 0) {
      setSelectedSceneId(project.scenes[0].id);
    }
  }, [selectedSceneId, project.scenes]);

  // キーボードショートカットフック
  const keyboardShortcuts = useKeyboardShortcuts(
    undoRedo,
    () => {
      // 現在のシーンとブロックを取得
      // console.log('page.tsx - onAddBlock callback - selectedSceneId:', selectedSceneId);
      if (!selectedSceneId) {
        // console.log('page.tsx - onAddBlock callback - selectedSceneId is null, returning');
        return;
      }
      
      const currentScene = project.scenes.find(s => s.id === selectedSceneId);
      if (!currentScene) return;
      
      const currentScript = currentScene.scripts[0];
      if (!currentScript) return;
      
      // 最後のセリフブロックからキャラクター情報を引き継ぐ
      const lastSerif = [...currentScript.blocks].reverse().find(b => b.characterId);
      const charId = lastSerif?.characterId || characters[0]?.id || '';
      const emotion = lastSerif?.emotion || 'normal';

      const newBlock = createScriptBlock(charId, emotion, characters);
      
      // 最後のブロックの後に挿入
      const insertIndex = currentScript.blocks.length;
      const newProject = blockOperations.handleInsertBlock(project, selectedSceneId, newBlock, insertIndex);
      setProject(newProject);
    },
    () => {}, // onDeleteSelectedBlocks - 使用しない
    () => {}, // onDuplicateSelectedBlocks - 使用しない
    () => {}, // onMoveBlockUp - 使用しない
    () => {}, // onMoveBlockDown - 使用しない
    () => {}, // onSelectAll - 使用しない
    () => {}, // onDeselectAll - 使用しない
    // ScriptEditor用の追加パラメータ
    (block: ScriptBlock, index: number) => {
      const newProject = blockOperations.handleInsertBlock(project, selectedSceneId, block, index);
      setProject(newProject);
    },
    (blockId: string) => {
      const newProject = blockOperations.handleDeleteBlock(project, selectedSceneId, blockId);
      setProject(newProject);
    },
    (blockId: string, updates: Partial<ScriptBlock>) => {
      const newProject = blockOperations.handleUpdateBlock(project, selectedSceneId, blockId, updates);
      setProject(newProject);
    },
    (fromIndex: number, toIndex: number) => {
      const newProject = blockOperations.handleMoveBlockByIndex(project, selectedSceneId, fromIndex, toIndex);
      setProject(newProject);
    },
    () => uiState.setIsCSVExportDialogOpen(true),
    () => {
      // 最下段へスクロール
      window.scrollTo(0, document.body.scrollHeight);
    },
    () => {
      // 最上段へスクロール
      window.scrollTo(0, 0);
    },
    () => {
      // 検索ダイアログを開く
      uiState.setIsSearchDialogOpen(true);
    },
    // ScriptEditorの状態
    project.scenes.find(s => s.id === selectedSceneId)?.scripts[0]?.blocks || [],
    characters,
    undefined,
    projectId,
    textareaRefs,
    (target) => {
      // ScriptEditorのmanualFocusTargetを設定
      // この関数はScriptEditor内で使用される
    },
    (isCtrlEnter) => {
      // ScriptEditorのisCtrlEnterBlockフラグを設定
      if (setIsCtrlEnterBlockRef.current) {
        setIsCtrlEnterBlockRef.current(isCtrlEnter);
        // console.log('page.tsx - Set isCtrlEnterBlock to:', isCtrlEnter);
      }
    },
    shortcutConfig.shortcuts,
    settings.addBlockSpeakerPicker,
    (mode, anchorIndex) => {
      requestSpeakerPickerRef.current?.(mode, anchorIndex);
    }
  );

  // 初期化処理は useProjectManagement フック内で行われるため、ここでは不要

  // プロジェクト変更時の履歴保存
  useEffect(() => {
    if (project.id && !undoRedo.isUndoRedoOperation.current) {
      // console.log('page.tsx - Pushing to history:', { projectId: project.id, selectedSceneId });
      undoRedo.pushToHistory(project, selectedSceneId);
    }
  }, [project, selectedSceneId]);

  // プロジェクト切り替え時に他のプロジェクトの履歴を削除
  useEffect(() => {
    if (project.id) {
      undoRedo.clearOtherProjectHistory(project.id);
    }
  }, [project.id]);

  // アンドゥ・リドゥの結果を処理
  useEffect(() => {
    if (keyboardShortcuts.undoResult) {
      applyHistoryResult(keyboardShortcuts.undoResult);
    }
  }, [keyboardShortcuts.undoResult, applyHistoryResult]);

  useEffect(() => {
    if (keyboardShortcuts.redoResult) {
      applyHistoryResult(keyboardShortcuts.redoResult);
    }
  }, [keyboardShortcuts.redoResult, applyHistoryResult]);

  // プロジェクト変更時の最終シーン保存
  useEffect(() => {
    if (project.id && selectedSceneId) {
      dataManagement.saveData(`voiscripter_project_${project.id}_lastScene`, selectedSceneId);
    }
  }, [project.id, selectedSceneId]);

  // プロジェクトごとのキャラクター保存は不要（voiscripter_charactersが共通設定として使用される）

  // プロジェクト変更時のグループ保存（遅延実行）
  useEffect(() => {
    if (project.id) {
      const timeoutId = setTimeout(() => {
        dataManagement.saveData(`voiscripter_project_${project.id}_groups`, JSON.stringify(groups));
      }, 3000); // 3秒後に保存
      
      return () => clearTimeout(timeoutId);
    }
  }, [project.id, groups]);

  // プロジェクト変更時の設定保存
  useEffect(() => {
    if (project.id) {
      dataManagement.saveData(`voiscripter_project_${project.id}`, JSON.stringify(project));
    }
  }, [project.id, project]);

  // プロジェクト変更時のプロジェクトリスト保存
  useEffect(() => {
    if (projectList.length > 0) {
      dataManagement.saveData('voiscripter_projectList', JSON.stringify(projectList));
    }
  }, [projectList]);

  // プロジェクト変更時のプロジェクトID保存
  useEffect(() => {
    if (projectId) {
      dataManagement.saveData('voiscripter_lastProject', projectId);
    }
  }, [projectId]);

  // ブロック選択状態の管理
  const handleBlockSelection = (blockId: string) => {
    setSelectedBlockIds(blockOperations.handleToggleBlockSelection(blockId, selectedBlockIds));
  };

  // ブロック更新処理
  const handleBlockUpdate = (blockId: string, updates: Partial<ScriptBlock>) => {
    const newProject = blockOperations.handleUpdateBlock(project, selectedSceneId, blockId, updates);
    setProject(newProject);
  };

  // スクリプト更新処理
  const handleScriptUpdate = (updates: any) => {
    const newProject = scriptManagement.handleUpdateScript(project, selectedSceneId, updates);
    setProject(newProject);
  };

  // スクリプトタイトル更新処理
  const handleScriptTitleUpdate = (newTitle: string) => {
    const newProject = scriptManagement.handleUpdateScriptTitle(project, selectedSceneId, newTitle);
    setProject(newProject);
  };

  const normalizeRestoredProject = (restored: Project, syncId: string, remoteUpdatedAt?: string): Project => {
    const safeName = restored.name?.trim() || '同期台本';
    const safeId = restored.id?.trim() || safeName;
    const scenes = (restored.scenes || []).length > 0
      ? restored.scenes.map((scene, sceneIndex) => {
          const scripts = (scene.scripts || []).length > 0
            ? scene.scripts.map((script, scriptIndex) => ({
                ...script,
                title: script.title?.trim() || scene.name || `シーン${sceneIndex + 1}`
              }))
            : [buildEmptyScript({ title: scene.name || `シーン${sceneIndex + 1}` })];
          return {
            ...scene,
            name: scene.name?.trim() || `シーン${sceneIndex + 1}`,
            scripts
          };
        })
      : [{
          id: Date.now().toString(),
          name: '新しいシーン',
          scripts: [buildEmptyScript({ title: '新しいシーン' })]
        }];

    return {
      ...restored,
      id: safeId,
      name: safeName,
      scenes,
      syncMeta: {
        ...(restored.syncMeta || {}),
        syncId,
        autoSyncEnabled: true,
        lastSyncedAt: remoteUpdatedAt || new Date().toISOString(),
      }
    };
  };

  const makeUniqueProjectId = (baseId: string): string => {
    const trimmed = baseId.trim() || 'synced-project';
    if (!projectList.includes(trimmed)) return trimmed;
    let index = 2;
    while (projectList.includes(`${trimmed}-${index}`)) {
      index += 1;
    }
    return `${trimmed}-${index}`;
  };

  useEffect(() => {
    if (!project.syncMeta?.syncId) return;
    if (!project.syncMeta.autoSyncEnabled) return;
    if (!syncSession) return;
    if (syncSession.uuid !== project.syncMeta.syncId) return;

    const intervalId = window.setInterval(async () => {
      try {
        const payload = JSON.stringify(buildSyncProjectPayload(project));
        const result = await syncToCloud(payload, {
          uuid: syncSession.uuid,
          password: syncSession.password,
        });
        setProject({
          ...project,
          syncMeta: {
            ...(project.syncMeta || {}),
            syncId: syncSession.uuid,
            autoSyncEnabled: true,
            lastSyncedAt: result.remoteUpdatedAt || new Date().toISOString(),
          }
        });
      } catch {
        // 自動同期のエラーは通知せず、次回周期で再試行
      }
    }, 5 * 60 * 1000);

    return () => window.clearInterval(intervalId);
  }, [project, syncSession, syncToCloud]);

  // プロジェクト新規作成
  const handleNewProject = () => {
    setIsProjectDialogOpen(true);
  };

  // 新規プロジェクトの初期ブロックに使う先頭キャラクターID（キャラ未設定時は undefined）。
  // これを handleNewProject に渡すと、説明テキストの代わりに最初のキャラの空ブロックが用意される。
  const getInitialProjectCharacterId = (): string | undefined =>
    characters.find(c => c.id)?.id;

  // 立ち絵ステージに表示するブロック（フォーカス中 → 見つからなければ現在シーンの最後のセリフ）
  const activeStageBlock = (() => {
    if (!settings.stagePanelEnabled || !selectedSceneId) return null;
    const blocks = project.scenes.find(s => s.id === selectedSceneId)?.scripts[0]?.blocks || [];
    const focused = activeBlockId ? blocks.find(b => b.id === activeBlockId) : undefined;
    if (focused?.characterId) return focused;
    return [...blocks].reverse().find(b => b.characterId) || null;
  })();

  // 検索機能
  const handleSearch = (query: string, searchAllScenes: boolean): SearchResult[] => {
    const results: SearchResult[] = [];
    const lowerQuery = query.toLowerCase();

    const scenesToSearch = searchAllScenes 
      ? project.scenes 
      : project.scenes.filter(s => s.id === selectedSceneId);

    scenesToSearch.forEach(scene => {
      const script = scene.scripts[0];
      if (!script) return;

      script.blocks.forEach((block, index) => {
        if (block.text.toLowerCase().includes(lowerQuery)) {
          results.push({
            blockId: block.id,
            sceneId: scene.id,
            sceneName: scene.name,
            blockIndex: index,
            text: block.text
          });
        }
      });
    });

    return results;
  };

  // 検索結果へのナビゲーション
  const handleNavigateToResult = useCallback((result: SearchResult, shouldScroll: boolean = true) => {
    const needsSceneChange = result.sceneId !== selectedSceneId;
    
    // シーンを切り替え
    if (needsSceneChange) {
      setSelectedSceneId(result.sceneId);
    }

    // ブロックを選択状態にする（シーン切り替えの場合は少し長めに待つ）
    const delay = needsSceneChange ? 200 : 50;
    setTimeout(() => {
      setSelectedBlockIds([result.blockId]);
      
      // shouldScrollがtrueの場合、またはブロックが画面外にある場合はスクロール
      setTimeout(() => {
        // data-block-index属性でブロックを検索
        const blockElement = document.querySelector(`[data-block-index="${result.blockIndex}"]`);
        if (blockElement) {
          const rect = blockElement.getBoundingClientRect();
          const windowHeight = window.innerHeight;
          const headerHeight = 128; // ヘッダーの高さを考慮
          
          // ブロックが画面外にあるかチェック
          const isOutOfView = rect.top < headerHeight || rect.bottom > windowHeight;
          
          // shouldScrollがtrueの場合、またはブロックが画面外にある場合はスクロール
          if (shouldScroll || isOutOfView) {
            const targetY = window.scrollY + rect.top - (windowHeight / 2) + (rect.height / 2) - headerHeight;
            
            window.scrollTo({
              top: Math.max(0, targetY),
              behavior: 'smooth'
            });
          }
        } else {
          // ブロックが見つからない場合、もう一度試す
          setTimeout(() => {
            const retryElement = document.querySelector(`[data-block-index="${result.blockIndex}"]`);
            if (retryElement) {
              const rect = retryElement.getBoundingClientRect();
              const windowHeight = window.innerHeight;
              const headerHeight = 128;
              const targetY = window.scrollY + rect.top - (windowHeight / 2) + (rect.height / 2) - headerHeight;
              
              window.scrollTo({
                top: Math.max(0, targetY),
                behavior: 'smooth'
              });
            }
          }, 200);
        }
      }, needsSceneChange ? 200 : 100);
    }, delay);
  }, [selectedSceneId, setSelectedSceneId, setSelectedBlockIds]);

  // 前の検索結果へ（スクロールなし）
  const handleNavigatePrevious = useCallback(() => {
    if (uiState.searchResults.length === 0) return;
    const newIndex = uiState.currentSearchResultIndex > 0 
      ? uiState.currentSearchResultIndex - 1 
      : uiState.searchResults.length - 1;
    uiState.setCurrentSearchResultIndex(newIndex);
    handleNavigateToResult(uiState.searchResults[newIndex], false);
  }, [uiState.searchResults, uiState.currentSearchResultIndex, uiState]);

  // 次の検索結果へ（スクロールなし）
  const handleNavigateNext = useCallback(() => {
    if (uiState.searchResults.length === 0) return;
    const newIndex = uiState.currentSearchResultIndex < uiState.searchResults.length - 1 
      ? uiState.currentSearchResultIndex + 1 
      : 0;
    uiState.setCurrentSearchResultIndex(newIndex);
    handleNavigateToResult(uiState.searchResults[newIndex], false);
  }, [uiState.searchResults, uiState.currentSearchResultIndex, uiState]);

  // 検索履歴に追加
  const handleAddToSearchHistory = (query: string) => {
    const newHistory = [query, ...uiState.searchHistory.filter(h => h !== query)].slice(0, 10);
    uiState.setSearchHistory(newHistory);
  };

  // 検索結果が更新されたらインデックスをリセット
  useEffect(() => {
    if (uiState.searchResults.length > 0 && uiState.currentSearchResultIndex >= uiState.searchResults.length) {
      uiState.setCurrentSearchResultIndex(0);
    }
  }, [uiState.searchResults, uiState.currentSearchResultIndex]);







  // データ保存先変更
  const handleSaveDirectoryChange = async (directory: string) => {
    try {
      await settings.handleSaveDirectoryChange(directory);
      showNotification('保存先を変更しました', 'success');
    } catch (error) {
      showNotification('保存先の変更に失敗しました', 'error');
    }
  };

  // テーマ変更
  const handleThemeChange = (isDark: boolean) => {
    theme.setTheme(isDark);
  };

  const handleOpenLatestDownload = async () => {
    const info = appUpdate.updateInfo || await appUpdate.checkForUpdates({ openDialogIfNeeded: false });
    if (info) {
      appUpdate.setIsUpdateDialogOpen(true);
      return;
    }
    showNotification('現在のバージョンは最新です', 'info');
  };

  // 通知表示
  const renderNotification = () => {
    if (!notification) return null;
    
    // 色の塗り分けはせず、パネル面のトーストにアイコンで種類を示す（エラーのみ destructive）
    const Icon = {
      success: CheckCircleIcon,
      error: ExclamationTriangleIcon,
      info: InformationCircleIcon
    }[notification.type];

    return (
      <div className="fixed top-4 right-4 z-50 flex items-start gap-2 max-w-sm px-4 py-3 rounded-2xl bg-panel text-fg text-[13px] ring-1 ring-hairline shadow-(--shadow-popover) whitespace-pre-line">
        <Icon className={`size-[18px] shrink-0 ${notification.type === 'error' ? 'text-destructive' : 'text-primary-text'}`} />
        <span>{notification.message}</span>
      </div>
    );
  };

  return (
    <div className={`min-h-screen ${theme.isDarkMode ? 'dark bg-canvas text-fg ' : 'bg-canvas text-fg'} transition-colors duration-300 `}>
      <Header
        characters={characters}
        onAddCharacter={characterManagement.handleAddCharacter}
        onUpdateCharacter={characterManagement.handleUpdateCharacter}
        onDeleteCharacter={characterManagement.handleDeleteCharacter}
        onThemeChange={handleThemeChange}
        onExportCSV={exportImport.handleExportCSV}
        onExportSerifOnly={exportImport.handleExportSerifOnly}
        onExportCharacterCSV={exportImport.handleExportCharacterCSV}
        onExportByGroups={exportImport.handleExportByGroups}
        onExportToClipboard={exportImport.handleExportToClipboard}
        onExportProjectJson={exportImport.handleExportProjectJson}
        onExportStoryboardPackage={() => { void exportImport.handleExportStoryboardPackage(); }}
        onExportPresetSeparator={exportImport.handleExportPresetSeparator}
        onImportCSV={exportImport.handleImportCSV}
        onImportCharacterCSV={exportImport.handleImportCharacterCSV}
        onImportJson={exportImport.handleImportJson}
        onImportStoryboardPackage={exportImport.handleImportStoryboardPackage}
        isDarkMode={theme.isDarkMode}
        saveDirectory={settings.saveDirectory}
        onSaveDirectoryChange={handleSaveDirectoryChange}
        groups={groups}
        onAddGroup={characterManagement.handleAddGroup}
        onDeleteGroup={characterManagement.handleDeleteGroup}
        onRenameGroup={characterManagement.handleRenameGroup}
        groupCredits={characterManagement.groupCredits}
        onSetGroupCredit={characterManagement.handleSetGroupCredit}
        onReorderCharacters={characterManagement.handleReorderCharacters}
        onReorderGroups={characterManagement.handleReorderGroups}
        projectName={project.name}
        onOpenProjectExplorer={() => uiState.setIsProjectExplorerOpen(true)}
        selectedBlockIds={uiState.selectedBlockIds}
        scenes={project.scenes}
        selectedSceneId={selectedSceneId}
        onAddScene={(name: string) => projectManagement.handleAddScene(name, characters)}
        onDuplicateScene={projectManagement.handleDuplicateScene}
        onRenameScene={projectManagement.handleRenameScene}
        onDeleteScene={(sceneId: string) => {
          delete sceneSelectionMemoryRef.current[sceneId];
          projectManagement.handleDeleteScene(sceneId);
        }}
        onSelectScene={(sceneId: string) => {
          // 現在のシーンの選択状態を保存
          if (selectedSceneId) {
            sceneSelectionMemoryRef.current[selectedSceneId] = selectedBlockIds;
          }
          // シーン切り替え
          projectManagement.handleSelectScene(sceneId);
          // 保存された選択状態を復元（なければ空配列）
          const savedSelection = sceneSelectionMemoryRef.current[sceneId] || [];
          setSelectedBlockIds(savedSelection);
        }}
        onReorderScenes={projectManagement.handleReorderScenes}
        onExportSceneCSV={exportImport.handleExportSceneCSV}
        onNewProject={handleNewProject}
        project={project}
        onOpenSettings={() => uiState.setIsSettingsOpen(true)}
        onOpenSearch={() => uiState.setIsSearchDialogOpen(true)}
        onOpenDataSync={() => uiState.setIsDataSyncOpen(true)}
        onOpenScriptView={() => uiState.setIsScriptViewOpen(true)}
        onNotification={showNotification}
        showLatestDownloadMenu={appUpdate.isUpdateSkipped}
        onOpenLatestDownload={handleOpenLatestDownload}
        projectList={projectManagement.projectList}
        getCharacterProjectStates={characterManagement.getCharacterProjectStates}
        saveCharacterProjectStates={characterManagement.saveCharacterProjectStates}
        blockDropTargetSceneId={blockDropTargetSceneId}
        isSearchOpen={uiState.isSearchDialogOpen}
        isScriptViewOpen={uiState.isScriptViewOpen}
        isDataSyncOpen={uiState.isDataSyncOpen}
        isSettingsDialogOpen={uiState.isSettingsOpen}
      />

      <main className="w-full max-w-none px-[clamp(0.5rem,1.6vw,1rem)] py-[clamp(1rem,2.2vw,2rem)] relative">
        {/* ローディング画面 */}
        <div 
          className={`absolute inset-0 flex items-center justify-center transition-opacity duration-500 ${
            isLoading ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
          }`}
        >
          <div className="text-center">
            <div className="flex justify-center space-x-2 mb-4">
              <div className="w-3 h-3 bg-primary rounded-full animate-bounce" style={{ animationDelay: '0ms' }}></div>
              <div className="w-3 h-3 bg-primary rounded-full animate-bounce" style={{ animationDelay: '150ms' }}></div>
              <div className="w-3 h-3 bg-primary rounded-full animate-bounce" style={{ animationDelay: '300ms' }}></div>
            </div>
            <p className="text-fg-sub">読み込み中...</p>
          </div>
        </div>
        
        {/* メインコンテンツ */}
        <div 
          className={`transition-opacity duration-1000 ${
            isLoading ? 'opacity-0' : 'opacity-100'
          }`}
        >
          {project && selectedSceneId ? (
          <div className="flex items-start gap-3">
          {settings.stagePanelEnabled && settings.stagePanelSide === 'left' && (
            <StagePanel characters={characters} activeBlock={activeStageBlock} />
          )}
          <div className="flex-1 min-w-0">
          <ScriptEditor
            script={project.scenes.find(s => s.id === selectedSceneId)?.scripts[0] || buildEmptyScript({ id: 'placeholder', title: 'placeholder' })}
            onUpdateBlock={handleBlockUpdate}
            onDeleteBlock={(blockId) => {
              if (project && selectedSceneId) {
                const newProject = blockOperations.handleDeleteBlock(project, selectedSceneId, blockId);
                setProject(newProject);
              }
            }}
            onDeleteBlocks={(blockIds) => {
              if (project && selectedSceneId) {
                const newProject = blockOperations.handleDeleteBlocks(project, selectedSceneId, blockIds);
                setProject(newProject);
              }
            }}
            onInsertBlock={(block, index) => {
              if (project && selectedSceneId) {
                const newProject = blockOperations.handleInsertBlock(project, selectedSceneId, block, index);
                setProject(newProject);
              }
            }}
            onMoveBlock={(fromIndex, toIndex) => {
              if (project && selectedSceneId) {
                const newProject = blockOperations.handleMoveBlockByIndex(project, selectedSceneId, fromIndex, toIndex);
                setProject(newProject);
              }
            }}
            onMoveBlocks={(blockIds, direction) => {
              if (project && selectedSceneId) {
                const newProject = blockOperations.handleMoveBlocks(project, selectedSceneId, blockIds, direction);
                setProject(newProject);
              }
            }}
            onMoveBlocksByIndex={(blockIds, toIndex) => {
              if (project && selectedSceneId) {
                const newProject = blockOperations.handleMoveBlocksByIndex(project, selectedSceneId, blockIds, toIndex);
                setProject(newProject);
              }
            }}
            onDuplicateBlocks={(blockIds) => {
              if (project && selectedSceneId) {
                const { project: newProject, newBlockIds } = blockOperations.handleDuplicateBlocks(project, selectedSceneId, blockIds);
                setProject(newProject);
                uiState.setSelectedBlockIds(newBlockIds);
              }
            }}
            selectedBlockIds={uiState.selectedBlockIds}
            onSelectedBlockIdsChange={uiState.setSelectedBlockIds}
            onOpenCSVExport={() => {
              uiState.setIsCSVExportDialogOpen(true);
            }}
            characters={characters}
            onDuplicateBlock={(blockId) => {
              if (project && selectedSceneId) {
                const newProject = blockOperations.handleDuplicateBlock(project, selectedSceneId, blockId);
                setProject(newProject);
              }
            }}
            onSelectAllBlocks={() => {
              if (project && selectedSceneId) {
                const allBlockIds = blockOperations.handleSelectAllBlocks(project, selectedSceneId);
                uiState.setSelectedBlockIds(allBlockIds);
              }
            }}
            onDeselectAllBlocks={uiState.handleDeselectAllBlocks}
            onToggleBlockSelection={(blockId) => {
              const newSelectedBlockIds = uiState.handleToggleBlockSelection(blockId, uiState.selectedBlockIds);
              uiState.setSelectedBlockIds(newSelectedBlockIds);
            }}
            textareaRefs={textareaRefs}
            setIsCtrlEnterBlock={(setIsCtrlEnterBlockFn) => {
              // ScriptEditorのsetIsCtrlEnterBlock関数を参照に保存
              setIsCtrlEnterBlockRef.current = setIsCtrlEnterBlockFn;
            }}
            setIsUndoRedoOperation={(setIsUndoRedoOperationFn) => {
              // ScriptEditorのsetIsUndoRedoOperation関数を参照に保存
              setIsUndoRedoOperationRef.current = setIsUndoRedoOperationFn;
            }}
            enterOnlyBlockAdd={settings.enterOnlyBlockAdd}
            isDarkMode={theme.isDarkMode}
            storyPanelAnchor={settings.storyPanelAnchor}
            addBlockSpeakerPicker={settings.addBlockSpeakerPicker}
            setRequestSpeakerPicker={(fn) => {
              // ScriptEditorのピッカー起動関数を参照に保存（キーボードショートカットから利用）
              requestSpeakerPickerRef.current = fn;
            }}
            reverseToolbarOrder={settings.reverseToolbarOrder}
            simpleMode={settings.simpleMode}
            bubbleTheme={settings.bubbleTheme}
            currentProjectId={projectId}
            onUpdateScript={handleScriptUpdate}
            onUndo={handleUndoAction}
            onRedo={handleRedoAction}
            canUndo={undoRedo.canUndo}
            canRedo={undoRedo.canRedo}
            onBlockDragStateChange={(isDragging, blockIds) => {
              setIsDraggingBlocks(isDragging);
              draggingBlockIdsRef.current = blockIds;
              if (!isDragging) {
                // ドラッグ終了時: ターゲットシーンが確定していれば移動実行
                const targetId = blockDropPrevSceneIdRef.current;
                if (targetId && selectedSceneId && targetId !== selectedSceneId && draggingBlockIdsRef.current.length > 0) {
                  // blockIdsは既にクリアされている可能性があるのでrefから取得済みの値を使う
                }
                // クリーンアップ
                setBlockDropTargetSceneId(null);
                blockDropPrevSceneIdRef.current = null;
                if (blockDropHoverTimerRef.current) {
                  clearTimeout(blockDropHoverTimerRef.current);
                  blockDropHoverTimerRef.current = null;
                }
              }
            }}
            onDragMovePosition={(x, y) => {
              // ドラッグ中のカーソル位置からシーンタブを検出
              const elements = document.elementsFromPoint(x, y);
              const sceneTab = elements.find(el => el.hasAttribute('data-scene-id'));
              const hoveredSceneId = sceneTab?.getAttribute('data-scene-id') || null;

              if (hoveredSceneId !== blockDropPrevSceneIdRef.current) {
                // ホバー先が変わった: タイマーリセット
                if (blockDropHoverTimerRef.current) {
                  clearTimeout(blockDropHoverTimerRef.current);
                  blockDropHoverTimerRef.current = null;
                }
                blockDropPrevSceneIdRef.current = hoveredSceneId;

                if (hoveredSceneId && hoveredSceneId !== selectedSceneIdRef.current) {
                  setBlockDropTargetSceneId(hoveredSceneId);
                  // 500ms ホバーでシーン切り替え＋ブロック移動
                  blockDropHoverTimerRef.current = setTimeout(() => {
                    const blockIdsToMove = [...draggingBlockIdsRef.current];
                    const currentProject = projectRef.current;
                    const currentSceneId = selectedSceneIdRef.current;
                    if (!currentProject || !currentSceneId || blockIdsToMove.length === 0) return;
                    const newProject = blockOperations.handleMoveBlocksToScene(
                      currentProject, currentSceneId, hoveredSceneId, blockIdsToMove,
                      currentProject.scenes.find(s => s.id === hoveredSceneId)?.scripts[0]?.blocks.length || 0
                    );
                    setProject(newProject);
                    sceneSelectionMemoryRef.current[currentSceneId] = [];
                    sceneSelectionMemoryRef.current[hoveredSceneId] = blockIdsToMove;
                    projectManagement.handleSelectScene(hoveredSceneId);
                    setSelectedBlockIds(blockIdsToMove);
                    setBlockDropTargetSceneId(null);
                    blockDropPrevSceneIdRef.current = null;
                  }, 500);
                } else {
                  setBlockDropTargetSceneId(null);
                }
              }
            }}
            onActiveBlockChange={setActiveBlockId}
          />
          </div>
          {settings.stagePanelEnabled && settings.stagePanelSide === 'right' && (
            <StagePanel characters={characters} activeBlock={activeStageBlock} />
          )}
          </div>
        ) : (
          // 現在開いているプロジェクトが存在しない、かつ、シーンがひとつもない場合
            // プロジェクトリストにdefaultのみしか存在しない場合（初回起動時、または、プロジェクトをすべて削除した場合）
            <div className="text-center py-12">
            <div>
              <h2 className="text-fg text-2xl font-bold mb-4">VoiScripter.へようこそ！</h2>
              <p className="text-fg-sub text-sm leading-relaxed mb-8">
                ここから台本を作りましょう。<br />新しいプロジェクトを作成するか、登場キャラクターの設定を行ってください。<br />すでに作った台本は上部のリストから読み込めます。
              </p>
              <div className="flex flex-col sm:flex-row gap-4 justify-center">
                <button
                  onClick={() => setIsProjectDialogOpen(true)}
                  className={`${buttonClass('primary')} px-6 py-3 text-sm`}
                >
                  新しいプロジェクトを作成
                </button>
                <button
                  onClick={() => uiState.setIsCharacterManagerOpen(true)}
                  className={`${buttonClass('secondary')} px-6 py-3 text-sm`}
                >
                  キャラクター設定を開く
                </button>
              </div>
              <p className="text-fg-sub text-sm mt-6 mb-4">
                詳しい使い方は設定からヘルプをご覧ください。
              </p>
              <div className="flex flex-col sm:flex-row gap-4 justify-center">
                <button
                  onClick={() => uiState.setIsSettingsOpen(true)}
                  className={`${buttonClass('secondary')} px-6 py-3 text-sm`}
                >
                  アプリ設定・ヘルプを開く
                </button>
              </div>

            </div>
            
          </div>
        )}
        </div>
      </main>

      {/* プロジェクトエクスプローラー */}
      <ProjectExplorer
        isOpen={uiState.isProjectExplorerOpen}
        onClose={() => uiState.setIsProjectExplorerOpen(false)}
        projectList={projectManagement.projectList}
        currentProjectId={projectId}
        explorer={projectExplorer}
        onSelectProject={(id) => {
          if (id !== projectId) {
            handleSelectProject(id);
          }
          uiState.setIsProjectExplorerOpen(false);
        }}
        onCreateProject={(name, folderId) => {
          try {
            projectManagement.handleNewProject(name, getInitialProjectCharacterId(), characters);
            if (folderId) {
              projectExplorer.moveProject(name, folderId);
            }
            showNotification(`プロジェクト「${name}」を作成しました`, 'success');
            uiState.setIsProjectExplorerOpen(false);
          } catch (error) {
            showNotification('プロジェクトの作成に失敗しました', 'error');
          }
        }}
        onDuplicateProject={async (id) => {
          const newId = await projectManagement.duplicateProjectById(id);
          // 複製は元と同じフォルダに置く
          const folderId = projectExplorer.tree.projectLocations[id] ?? null;
          if (newId && folderId) {
            projectExplorer.moveProject(newId, folderId);
          }
        }}
        onRenameProject={async (oldId, newName) => {
          await projectManagement.renameProjectById(oldId, newName);
          projectExplorer.notifyProjectRenamed(oldId, newName);
        }}
        onDeleteProject={async (id) => {
          try {
            await projectManagement.deleteProjectById(id);
            projectExplorer.notifyProjectDeleted(id);
          } catch (error) {
            // 通知はdeleteProjectById内で表示済み
          }
        }}
        onDeleteFolderRecursive={async (folderId) => {
          const { projectIds } = collectFolderContents(projectExplorer.tree, folderId, projectManagement.projectList);
          try {
            for (const pid of projectIds) {
              await projectManagement.deleteProjectById(pid, { silent: true });
            }
            projectExplorer.removeFolder(folderId);
            showNotification(
              projectIds.length > 0
                ? `フォルダと${projectIds.length}個のプロジェクトを削除しました`
                : 'フォルダを削除しました',
              'success'
            );
          } catch (error) {
            showNotification('フォルダの削除に失敗しました', 'error');
          }
        }}
      />

      {/* ProjectDialog */}
      <ProjectDialog
        isOpen={uiState.isProjectDialogOpen}
        onClose={() => uiState.setIsProjectDialogOpen(false)}
        onConfirm={(projectName) => {
          try {
            const newProject = projectManagement.handleNewProject(projectName, getInitialProjectCharacterId(), characters);
            setProject(newProject);
            showNotification('プロジェクトを作成しました', 'success');
            uiState.setIsProjectDialogOpen(false);
          } catch (error) {
            showNotification('プロジェクトの作成に失敗しました', 'error');
          }
        }}
        existingProjects={projectManagement.projects.map(p => p.name)}
        title="新しいプロジェクト"
        submitButtonText="作成"
        placeholder="プロジェクト名を入力"
      />

      {/* CSVExportDialog */}
      <CSVExportDialog
        isOpen={uiState.isCSVExportDialogOpen}
        onClose={() => uiState.setIsCSVExportDialogOpen(false)}
        characters={characters}
        groups={groups}
        selectedBlockIds={uiState.selectedBlockIds}
        onExportCSV={(includeTogaki = false, selectedOnly = false, fileFormat = 'csv', includeUserPreset = false) => {
          exportImport.handleExportCSV(includeTogaki, selectedOnly, fileFormat, includeUserPreset);
        }}
        onExportSerifOnly={(selectedOnly = false, fileFormat = 'csv', includeTogaki = false, includeUserPreset = false) => {
          exportImport.handleExportSerifOnly(selectedOnly, fileFormat, includeTogaki, includeUserPreset);
        }}
        onExportByGroups={(selectedGroups, exportType, includeTogaki = false, selectedOnly = false, sceneIds, fileFormat = 'csv', includeUserPreset = false) => {
          exportImport.handleExportByGroups(selectedGroups, exportType, includeTogaki, selectedOnly, sceneIds, fileFormat, includeUserPreset);
        }}
        onExportCharacterCSV={() => {
          exportImport.handleExportCharacterCSV();
        }}
        onExportToClipboard={(serifOnly = false, selectedOnly = false, includeTogaki = false, selectedGroups) => {
          exportImport.handleExportToClipboard(serifOnly, selectedOnly, includeTogaki, selectedGroups);
        }}
        scenes={project.scenes}
        selectedSceneId={selectedSceneId}
        onExportSceneCSV={(sceneIds, exportType, includeTogaki, selectedOnly, fileFormat = 'csv', includeUserPreset = false) => {
          exportImport.handleExportSceneCSV(sceneIds, exportType, includeTogaki, selectedOnly, fileFormat, includeUserPreset);
        }}
        onExportStoryboardPackage={() => { void exportImport.handleExportStoryboardPackage(); }}
        onExportProjectJson={() => {
          exportImport.handleExportProjectJson();
        }}
        onExportPresetSeparator={(separator, includeTogaki, selectedOnly, fileFormat, useGroupExport, selectedGroups, useSceneExport, sceneIds) => {
          exportImport.handleExportPresetSeparator(separator, includeTogaki, selectedOnly, fileFormat, useGroupExport, selectedGroups, useSceneExport, sceneIds);
        }}
        project={project}
        groupCredits={characterManagement.groupCredits}
        onNotification={showNotification}
      />

      {/* CharacterManager */}
      <CharacterManager
        isOpen={uiState.isCharacterManagerOpen}
        onClose={() => uiState.setIsCharacterManagerOpen(false)}
        characters={characters}
        onAddCharacter={characterManagement.handleAddCharacter}
        onUpdateCharacter={characterManagement.handleUpdateCharacter}
        onDeleteCharacter={characterManagement.handleDeleteCharacter}
        groups={groups}
        onAddGroup={characterManagement.handleAddGroup}
        onDeleteGroup={characterManagement.handleDeleteGroup}
        onRenameGroup={characterManagement.handleRenameGroup}
        groupCredits={characterManagement.groupCredits}
        onSetGroupCredit={characterManagement.handleSetGroupCredit}
        onReorderCharacters={characterManagement.handleReorderCharacters}
        onReorderGroups={characterManagement.handleReorderGroups}
        currentProjectId={projectId}
        projectList={projectList}
        getCharacterProjectStates={characterManagement.getCharacterProjectStates}
        saveCharacterProjectStates={characterManagement.saveCharacterProjectStates}
      />

      {/* ビュー（チャット / キャラ台詞） */}
      <ScriptViewDialog
        isOpen={uiState.isScriptViewOpen}
        onClose={() => uiState.setIsScriptViewOpen(false)}
        project={project}
        characters={characters}
        selectedSceneId={selectedSceneId}
        onNavigateToResult={handleNavigateToResult}
        isDarkMode={theme.isDarkMode}
      />

      {/* Settings */}
      <Settings
        isOpen={uiState.isSettingsOpen}
        onClose={() => uiState.setIsSettingsOpen(false)}
        saveDirectory={settings.saveDirectory}
        onSaveDirectoryChange={settings.handleSaveDirectoryChange}
        enterOnlyBlockAdd={settings.enterOnlyBlockAdd}
        onEnterOnlyBlockAddChange={settings.handleEnterOnlyBlockAddChange}
        addBlockSpeakerPicker={settings.addBlockSpeakerPicker}
        onAddBlockSpeakerPickerChange={settings.handleAddBlockSpeakerPickerChange}
        reverseToolbarOrder={settings.reverseToolbarOrder}
        onReverseToolbarOrderChange={settings.handleReverseToolbarOrderChange}
        fontSize={settings.fontSize}
        onFontSizeChange={settings.handleFontSizeChange}
        simpleMode={settings.simpleMode}
        onSimpleModeChange={settings.handleSimpleModeChange}
        bubbleTheme={settings.bubbleTheme}
        onBubbleThemeChange={settings.handleBubbleThemeChange}
        stagePanelEnabled={settings.stagePanelEnabled}
        onStagePanelEnabledChange={settings.handleStagePanelEnabledChange}
        stagePanelSide={settings.stagePanelSide}
        onStagePanelSideChange={settings.handleStagePanelSideChange}
        storyPanelAnchor={settings.storyPanelAnchor}
        onStoryPanelAnchorChange={settings.handleStoryPanelAnchorChange}
        showLatestDownloadMenu={appUpdate.isUpdateSkipped}
        onOpenLatestDownload={handleOpenLatestDownload}
        shortcuts={shortcutConfig.shortcuts}
        onUpdateShortcut={shortcutConfig.updateShortcut}
        onResetShortcuts={shortcutConfig.resetShortcuts}
      />

      {/* SearchDialog */}
      <SearchDialog
        isOpen={uiState.isSearchDialogOpen}
        onClose={() => {
          uiState.setIsSearchDialogOpen(false);
          uiState.setSearchResults([]);
          uiState.setCurrentSearchResultIndex(0);
        }}
        project={project}
        selectedSceneId={selectedSceneId}
        onSearch={useCallback((query: string, searchAllScenes: boolean) => {
          const results = handleSearch(query, searchAllScenes);
          uiState.setSearchResults(results);
          if (results.length > 0) {
            uiState.setCurrentSearchResultIndex(0);
            // 最初の結果に移動（スクロールあり）
            setTimeout(() => {
              handleNavigateToResult(results[0], true);
            }, 100);
          } else {
            uiState.setCurrentSearchResultIndex(0);
          }
          return results;
        }, [handleSearch, uiState, handleNavigateToResult])}
        onNavigateToResult={handleNavigateToResult}
        currentResultIndex={uiState.currentSearchResultIndex}
        totalResults={uiState.searchResults.length}
        onNavigatePrevious={handleNavigatePrevious}
        onNavigateNext={handleNavigateNext}
        searchHistory={uiState.searchHistory}
        onAddToHistory={handleAddToSearchHistory}
      />

      {/* DataSyncDialog */}
      <DataSyncDialog
        isOpen={uiState.isDataSyncOpen}
        onClose={() => uiState.setIsDataSyncOpen(false)}
        syncId={project.syncMeta?.syncId}
        lastSyncedAt={project.syncMeta?.lastSyncedAt}
        currentData={JSON.stringify(buildSyncProjectPayload(project))}
        currentCharacterData={JSON.stringify(buildCharacterSyncPayload(characters, groups))}
        onDataRestored={async (restoredDataJson, restoredSyncId, remoteUpdatedAt, password) => {
          try {
            if (
              project.syncMeta?.syncId === restoredSyncId &&
              project.syncMeta?.lastSyncedAt &&
              remoteUpdatedAt &&
              new Date(project.syncMeta.lastSyncedAt).getTime() > new Date(remoteUpdatedAt).getTime()
            ) {
              const useCloud = window.confirm(
                `ローカルの最終同期日時 (${new Date(project.syncMeta.lastSyncedAt).toLocaleString()}) が\n` +
                `クラウド側 (${new Date(remoteUpdatedAt).toLocaleString()}) より新しい可能性があります。\n\n` +
                `クラウドデータで上書きしますか？`
              );
              if (!useCloud) return false;
            }
            const parsed = JSON.parse(restoredDataJson) as Project;
            const normalized = normalizeRestoredProject(parsed, restoredSyncId, remoteUpdatedAt);
            const targetProjectId =
              project.syncMeta?.syncId === restoredSyncId
                ? project.id
                : makeUniqueProjectId(normalized.id);
            const restoredProject = { ...normalized, id: targetProjectId };

            // projectId 切替時の再読込で古いローカルデータに上書きされないよう、
            // 先に復元プロジェクトを永続化してから状態を切り替える
            await dataManagement.saveData(
              `voiscripter_project_${targetProjectId}`,
              JSON.stringify(restoredProject)
            );
            if (restoredProject.scenes[0]?.id) {
              await dataManagement.saveData(
                `voiscripter_project_${targetProjectId}_lastScene`,
                restoredProject.scenes[0].id
              );
            }

            setProject(restoredProject);
            setProjectId(targetProjectId);
            setProjectList(prev => (prev.includes(targetProjectId) ? prev : [...prev, targetProjectId]));
            setSelectedSceneId(restoredProject.scenes[0]?.id ?? null);
            if (password) {
              setSyncSession({ uuid: restoredSyncId, password });
            }
            showNotification('データを復元しました', 'success');
            return true;
          } catch (e) {
            showNotification('データの復元に失敗しました', 'error');
            return false;
          }
        }}
        onSyncSuccess={(activeSyncId, password, remoteUpdatedAt) => {
          if (!activeSyncId) return;
          if (password) {
            setSyncSession({ uuid: activeSyncId, password });
          }
          setProject({
            ...project,
            syncMeta: {
              ...(project.syncMeta || {}),
              syncId: activeSyncId,
              autoSyncEnabled: true,
              lastSyncedAt: remoteUpdatedAt || new Date().toISOString(),
            }
          });
        }}
        onCharactersRestored={(charactersDataJson) => {
          try {
            const payload = JSON.parse(charactersDataJson) as LightweightCharacterSyncPayload;
            const restored = restoreCharactersFromSyncPayload(payload, characters, groups);
            setCharacters(restored.characters);
            setGroups(restored.groups);
            showNotification('キャラクター設定を復元しました（アイコンはローカルデータを使用）', 'success');
          } catch {
            showNotification('キャラクター設定の復元に失敗しました', 'error');
          }
        }}
      />

      <UpdateDialog
        isOpen={appUpdate.isUpdateDialogOpen}
        updateInfo={appUpdate.updateInfo}
        skipChecked={appUpdate.isUpdateSkipped}
        onSkipCheckedChange={(checked) => {
          appUpdate.setSkipForLatest(checked);
        }}
        onClose={() => appUpdate.setIsUpdateDialogOpen(false)}
      />

      {/* 通知 */}
      {renderNotification()}
    </div>
  );
}