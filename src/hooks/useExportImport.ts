import { Project, ScriptBlock, Character, MaterialCredit, EmotionSetting } from '@/types';
import { buildEmptyScript } from '@/utils/scriptDefaults';
import { DataManagementHook } from './useDataManagement';
import { loadStoryPanelAsset, removeStoryPanelAsset, saveStoryPanelAsset } from '@/utils/storyPanelAssets';
import { buildStoryboardPackage, dataUrlToBytes, PackageImage, writeStoryboardPackage } from '@/utils/storyboardPackageWriter';
import packageJson from '../../package.json';
import {
  importStoryboardPackage,
  loadPackageImages,
  readStoryboardPackage,
  StoryboardPackageError,
  summarizeStoryboardImport
} from '@/utils/storyboardPackage';

export interface ExportImportHook {
  handleExportCSV: (includeTogaki?: boolean, selectedOnly?: boolean, fileFormat?: 'csv' | 'txt', includeUserPreset?: boolean) => Promise<void>;
  handleExportSerifOnly: (selectedOnly?: boolean, fileFormat?: 'csv' | 'txt', includeTogaki?: boolean, includeUserPreset?: boolean) => Promise<void>;
  handleExportByGroups: (
    selectedGroups: string[],
    exportType: 'full' | 'serif-only',
    includeTogaki?: boolean,
    selectedOnly?: boolean,
    sceneIds?: string[],
    fileFormat?: 'csv' | 'txt',
    includeUserPreset?: boolean
  ) => Promise<void>;
  handleExportCharacterCSV: () => void;
  handleExportToClipboard: (serifOnly?: boolean, selectedOnly?: boolean, includeTogaki?: boolean, selectedGroups?: string[]) => Promise<void>;
  handleImportCSV: (file: File, options?: { mode: 'append' | 'new'; projectName?: string }) => Promise<void>;
  handleImportCharacterCSV: (file: File) => Promise<void>;
  handleImportJson: (file: File) => Promise<void>;
  /** 絵コンテの交換パッケージ（.vsbx）を読み込み、台本と区切り（カットの絵）を取り込む */
  handleImportStoryboardPackage: (file: File) => Promise<void>;
  handleExportProjectJson: () => void;
  /** VoiScripterBoard との共用ファイル（.vsbx）を書き出す（全シーン） */
  handleExportStoryboardPackage: () => Promise<void>;
  handleExportSceneCSV: (
    sceneIds: string[],
    exportType: 'full' | 'serif-only',
    includeTogaki: boolean,
    selectedOnly: boolean,
    fileFormat?: 'csv' | 'txt',
    includeUserPreset?: boolean
  ) => Promise<void>;
  handleExportPresetSeparator: (
    separator: string,
    includeTogaki: boolean,
    selectedOnly: boolean,
    fileFormat: 'csv' | 'txt',
    useGroupExport: boolean,
    selectedGroups: string[],
    useSceneExport: boolean,
    sceneIds: string[]
  ) => Promise<void>;
}

/**
 * 区切りの絵を .vsbx に入れる形にする。PNG と JPEG はそのまま、それ以外（WebP など）は PNG に変換する
 * （VoiScripterBoard で読める形式にそろえるため）。読めない絵は null。
 */
const toPackageImage = async (dataUrl: string): Promise<PackageImage | null> => {
  const decoded = dataUrlToBytes(dataUrl);
  if (!decoded) return null;
  if (decoded.mime === 'image/png') return { bytes: decoded.bytes, extension: 'png' };
  if (decoded.mime === 'image/jpeg' || decoded.mime === 'image/jpg') return { bytes: decoded.bytes, extension: 'jpg' };
  const png = await new Promise<string | null>(resolve => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) { resolve(null); return; }
      context.drawImage(img, 0, 0);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
  const converted = png ? dataUrlToBytes(png) : null;
  return converted ? { bytes: converted.bytes, extension: 'png' } : null;
};

export const useExportImport = (
  project: Project,
  characters: Character[],
  groups: string[],
  selectedBlockIds: string[],
  selectedSceneId: string | null,
  dataManagement: DataManagementHook,
  onNotification: (message: string, type: 'success' | 'error' | 'info') => void,
  onProjectUpdate: (project: Project) => void,
  onProjectIdUpdate: (id: string) => void,
  onProjectListUpdate: (list: string[] | ((prev: string[]) => string[])) => void,
  onSelectedSceneIdUpdate: (id: string | null) => void,
  onCharactersUpdate: (characters: Character[]) => void,
  onGroupsUpdate: (groups: string[]) => void
): ExportImportHook => {

  // CSVエンコード関数
  const encodeCSV = (rows: string[][]) => {
    return rows.map(row =>
      row.map(cell => {
        if (cell.includes(',') || cell.includes('\n') || cell.includes('"')) {
          return `"${cell.replace(/"/g, '""')}"`;
        }
        return cell;
      }).join(',')
    ).join('\r\n');
  };

  // ブロックのユーザープリセット名を取得するヘルパー
  const getPresetName = (block: { characterId: string; userPresetId?: string }): string => {
    if (!block.characterId || !block.userPresetId) return '';
    const char = characters.find(c => c.id === block.characterId);
    if (!char?.userPresets) return '';
    return char.userPresets.find(p => p.id === block.userPresetId)?.name || '';
  };

  // CSVエクスポート（話者,セリフ）
  const handleExportCSV = async (includeTogaki?: boolean, selectedOnly?: boolean, fileFormat?: 'csv' | 'txt', includeUserPreset?: boolean) => {
    let allBlocks = project.scenes.flatMap(scene => scene.scripts[0]?.blocks || []);
    
    if (selectedOnly && selectedBlockIds.length > 0) {
      allBlocks = allBlocks.filter(block => selectedBlockIds.includes(block.id));
    }
    
    const rows = allBlocks
      .filter(block => includeTogaki ? true : block.characterId)
      .map(block => {
        if (!block.characterId) {
          const row = ['ト書き', block.text.replace(/\n/g, '\\n')];
          if (includeUserPreset) row.push('');
          return row;
        }
        const char = characters.find(c => c.id === block.characterId);
        const row = [char ? char.name : '', block.text.replace(/\n/g, '\\n')];
        if (includeUserPreset) row.push(getPresetName(block));
        return row;
      });

    const csv = encodeCSV(rows);
    const extension = fileFormat === 'txt' ? 'txt' : 'csv';
    const defaultName = `${project.name || 'project'}_all_scenes.${extension}`;
    
    if (window.electronAPI) {
      try {
        await window.electronAPI.saveCSVFile(defaultName, csv);
      } catch (error) {
        console.error('ファイル保存エラー:', error);
        onNotification('ファイルの保存に失敗しました。', 'error');
      }
    } else {
      const mimeType = fileFormat === 'txt' ? 'text/plain;charset=utf-8;' : 'text/csv;charset=utf-8;';
      const blob = new Blob([csv], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = defaultName;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  // セリフのみエクスポート（ト書きは含めない）
  const handleExportSerifOnly = async (selectedOnly?: boolean, fileFormat?: 'csv' | 'txt', includeTogaki?: boolean, includeUserPreset?: boolean) => {
    let allBlocks = project.scenes.flatMap(scene => scene.scripts[0]?.blocks || []);
    
    if (selectedOnly && selectedBlockIds.length > 0) {
      allBlocks = allBlocks.filter(block => selectedBlockIds.includes(block.id));
    }
    
    const rows = allBlocks
      .filter(block => includeTogaki ? true : block.characterId)
      .map(block => [block.text]);
    
    const csv = encodeCSV(rows);
    const extension = fileFormat === 'txt' ? 'txt' : 'csv';
    const defaultName = `${project.name || 'project'}_all_scenes_${includeTogaki ? 'with_togaki' : 'serif_only'}.${extension}`;
    
    if (window.electronAPI) {
      try {
        await window.electronAPI.saveCSVFile(defaultName, csv);
      } catch (error) {
        console.error('ファイル保存エラー:', error);
        onNotification('ファイルの保存に失敗しました。', 'error');
      }
    } else {
      const mimeType = fileFormat === 'txt' ? 'text/plain;charset=utf-8;' : 'text/csv;charset=utf-8;';
      const blob = new Blob([csv], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = defaultName;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  // グループ別エクスポート
  const handleExportByGroups = async (
    selectedGroups: string[],
    exportType: 'full' | 'serif-only',
    includeTogaki?: boolean,
    selectedOnly?: boolean,
    sceneIds?: string[],
    fileFormat?: 'csv' | 'txt',
    includeUserPreset?: boolean
  ) => {
    // 特定のシーンのみCSVを出力がONの場合はシーンごとに処理
    if (Array.isArray(sceneIds) && sceneIds.length > 0) {
      const targetScenes = project.scenes.filter(s => sceneIds.includes(s.id));
      
      for (const scene of targetScenes) {
        const script = scene.scripts[0];
        for (const group of selectedGroups) {
          const groupCharacterIds = characters
            .filter(char => char.group === group)
            .map(char => char.id);
          
          let groupBlocks = script.blocks.filter(block =>
            (block.characterId && groupCharacterIds.includes(block.characterId))
          );
          
          if (includeTogaki) {
            groupBlocks = [
              ...groupBlocks,
              ...script.blocks.filter(block => !block.characterId)
            ];
          }
          
          if (selectedOnly && selectedBlockIds.length > 0) {
            groupBlocks = groupBlocks.filter(block => selectedBlockIds.includes(block.id));
          }
          
          if (groupBlocks.length === 0) continue;
          
          let rows: string[][];
          let filename: string;
          
          if (exportType === 'full') {
            rows = groupBlocks.map(block => {
              if (!block.characterId) {
                const row = ['ト書き', block.text.replace(/\n/g, '\\n')];
                if (includeUserPreset) row.push('');
                return row;
              }
              const char = characters.find(c => c.id === block.characterId);
              const row = [char ? char.name : '', block.text.replace(/\n/g, '\\n')];
              if (includeUserPreset) row.push(getPresetName(block));
              return row;
            });
          } else {
            rows = groupBlocks.map(block => [block.text.replace(/\n/g, '\\n')]);
          }

          const extension = fileFormat === 'txt' ? 'txt' : 'csv';
          filename = `${project.name || 'project'}_${scene.name}_${group}.${extension}`;
          const csv = encodeCSV(rows);
          
          if (window.electronAPI) {
            try {
              await window.electronAPI.saveCSVFile(filename, csv);
            } catch (error) {
              onNotification(`グループ「${group}」のファイルの保存に失敗しました。`, 'error');
            }
          } else {
            const mimeType = fileFormat === 'txt' ? 'text/plain;charset=utf-8;' : 'text/csv;charset=utf-8;';
            const blob = new Blob([csv], { type: mimeType });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
          }
        }
      }
    } else {
      // 特定のシーンのみCSVを出力がOFFの場合は全シーンを結合して処理
      for (const group of selectedGroups) {
        const groupCharacterIds = characters
          .filter(char => char.group === group)
          .map(char => char.id);
        
        // 全シーンのブロックを結合
        let allGroupBlocks = project.scenes.flatMap(scene => {
          const script = scene.scripts[0];
          if (!script) return [];
          
          return script.blocks.filter(block =>
            (block.characterId && groupCharacterIds.includes(block.characterId))
          );
        });
        
        if (includeTogaki) {
          const allTogakiBlocks = project.scenes.flatMap(scene => {
            const script = scene.scripts[0];
            if (!script) return [];
            return script.blocks.filter(block => !block.characterId);
          });
          allGroupBlocks = [...allGroupBlocks, ...allTogakiBlocks];
        }
        
        if (selectedOnly && selectedBlockIds.length > 0) {
          allGroupBlocks = allGroupBlocks.filter(block => selectedBlockIds.includes(block.id));
        }
        
        if (allGroupBlocks.length === 0) continue;
        
        let rows: string[][];
        let filename: string;
        
        if (exportType === 'full') {
          rows = allGroupBlocks.map(block => {
            if (!block.characterId) {
              const row = ['ト書き', block.text.replace(/\n/g, '\\n')];
              if (includeUserPreset) row.push('');
              return row;
            }
            const char = characters.find(c => c.id === block.characterId);
            const row = [char ? char.name : '', block.text.replace(/\n/g, '\\n')];
            if (includeUserPreset) row.push(getPresetName(block));
            return row;
          });
        } else {
          rows = allGroupBlocks.map(block => [block.text.replace(/\n/g, '\\n')]);
        }

        const extension = fileFormat === 'txt' ? 'txt' : 'csv';
        filename = `${project.name || 'project'}_all_scenes_${group}.${extension}`;
        const csv = encodeCSV(rows);
        
        if (window.electronAPI) {
          try {
            await window.electronAPI.saveCSVFile(filename, csv);
          } catch (error) {
            onNotification(`グループ「${group}」のファイルの保存に失敗しました。`, 'error');
          }
        } else {
          const mimeType = fileFormat === 'txt' ? 'text/plain;charset=utf-8;' : 'text/csv;charset=utf-8;';
          const blob = new Blob([csv], { type: mimeType });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.click();
          URL.revokeObjectURL(url);
        }
      }
    }
  };

  // キャラクター設定のCSVエクスポート
  const handleExportCharacterCSV = () => {
    const rows = [
      ['ID', '名前', 'アイコン', 'グループ', '背景色', '無効プロジェクト', 'ユーザープリセット', '素材クレジット', '表情差分'],
      ...characters.map(char => {
        // normal 以外の表情差分（アイコン＋プリセット連動）をJSONで往復させる
        const extraEmotions = Object.fromEntries(
          Object.entries(char.emotions).filter(([key]) => key !== 'normal')
        );
        return [
          char.id,
          char.name,
          char.emotions.normal.iconUrl,
          char.group,
          char.backgroundColor || '#e5e7eb',
          char.disabledProjects ? char.disabledProjects.join(';') : '',
          char.userPresets && char.userPresets.length > 0 ? JSON.stringify(char.userPresets) : '',
          char.materialCredit && Object.values(char.materialCredit).some(v => v) ? JSON.stringify(char.materialCredit) : '',
          Object.keys(extraEmotions).length > 0 ? JSON.stringify(extraEmotions) : ''
        ];
      })
    ];
    
    const csv = encodeCSV(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `characters.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // クリップボードに出力
  const handleExportToClipboard = async (serifOnly?: boolean, selectedOnly?: boolean, includeTogaki?: boolean, selectedGroups?: string[]) => {
    let allBlocks = project.scenes.flatMap(scene => scene.scripts[0]?.blocks || []);

    if (selectedOnly && selectedBlockIds.length > 0) {
      allBlocks = allBlocks.filter(block => selectedBlockIds.includes(block.id));
    }

    if (selectedGroups && selectedGroups.length > 0) {
      const groupCharacterIds = characters
        .filter(char => selectedGroups.includes(char.group))
        .map(char => char.id);
      allBlocks = allBlocks.filter(block =>
        (block.characterId && groupCharacterIds.includes(block.characterId)) ||
        (!block.characterId && includeTogaki)
      );
    }

    let text: string;
    if (serifOnly) {
      text = allBlocks
        .filter(block => includeTogaki ? true : block.characterId)
        .map(block => block.text)
        .join('\n');
    } else {
      text = allBlocks
        .filter(block => includeTogaki ? true : block.characterId)
        .map(block => {
          if (block.characterId) {
            const char = characters.find(c => c.id === block.characterId);
            return `${char ? char.name : ''}: ${block.text}`;
          } else {
            return block.text;
          }
        })
        .join('\n');
    }
    
    try {
      await navigator.clipboard.writeText(text);
      onNotification('クリップボードにコピーしました。', 'success');
    } catch (error) {
      onNotification('クリップボードへの出力に失敗しました。', 'error');
    }
  };

  // CSVインポート（話者,セリフ）
  const handleImportCSV = async (file: File, options?: { mode: 'append' | 'new'; projectName?: string }) => {
    try {
      const text = await file.text();
      
      // CSVパース関数
      const parseCSV = (csvText: string) => {
        const lines = csvText.split(/\r?\n/).filter(line => line.trim() !== '');
        return lines.map(line => {
          const result = [];
          let current = '';
          let inQuotes = false;
          
          for (let i = 0; i < line.length; i++) {
            const char = line[i];
            
            if (char === '"') {
              if (inQuotes && line[i + 1] === '"') {
                current += '"';
                i++;
              } else {
                inQuotes = !inQuotes;
              }
            } else if (char === ',' && !inQuotes) {
              result.push(current.trim());
              current = '';
            } else {
              current += char;
            }
          }
          
          result.push(current.trim());
          return result;
        });
      };

      const rows = parseCSV(text);
      let dataRows = rows;
      if (rows.length > 0 && (rows[0][0].includes('ID') || rows[0][1]?.includes('名前') || rows[0][0].toLowerCase().includes('id'))) {
        dataRows = rows.slice(1);
      }
      
      const newBlocks: ScriptBlock[] = dataRows
        .filter(row => row.length >= 2 && (row[0] || row[1]))
        .map(([speaker, text]) => {
          const character = characters.find(c => c.name === speaker);
          
          if (character) {
            return {
              id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
              characterId: character.id,
              emotion: 'normal',
              text: (text || '').replace(/\\n/g, '\n').replace(/\n/g, '\n')
            };
          } else if(speaker === 'ト書き'){
            return {
              id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
              characterId: '',
              emotion: 'normal',
              text: (text || '').replace(/\\n/g, '\n').replace(/\n/g, '\n')
            };
          } else {
            return {
              id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
              characterId: '',
              emotion: 'normal',
              text: `【${speaker}】${(text || '').replace(/\\n/g, '\n').replace(/\n/g, '\n')}`
            };
          }
        });

      if (options?.mode === 'new') {
        if (!options.projectName) return;
        
        const newSceneId = Date.now().toString();
        const newScriptId = Date.now().toString() + Math.random().toString(36).substr(2, 9);
        const baseScript = buildEmptyScript({ id: newScriptId, title: options.projectName });
        const newProject = {
          id: options.projectName,
          name: options.projectName,
          scenes: [
            {
              id: newSceneId,
              name: options.projectName,
              scripts: [
                {
                  ...baseScript,
                  blocks: newBlocks
                }
              ]
            }
          ]
        };
        
        dataManagement.saveData(`voiscripter_project_${options.projectName}`, JSON.stringify(newProject));
        
        // プロジェクトリストを更新
        onProjectListUpdate((prev: string[]) => {
          const name = options.projectName as string;
          return prev.includes(name) ? prev : [...prev, name];
        });
        
        onProjectUpdate(newProject);
        onProjectIdUpdate(options.projectName);
        onSelectedSceneIdUpdate(newSceneId);
        onNotification(`${newBlocks.length}個のブロックを新規プロジェクト「${options.projectName}」にインポートしました。`, 'success');
      } else {
        // 既存プロジェクトへの追加
        if (!project || !selectedSceneId) {
          onNotification('プロジェクトまたはシーンが選択されていません。', 'error');
          return;
        }
        
        const currentScene = project.scenes.find(s => s.id === selectedSceneId);
        if (!currentScene) {
          onNotification('選択されたシーンが見つかりません。', 'error');
          return;
        }
        
        const currentScript = currentScene.scripts[0];
        if (!currentScript) {
          onNotification('選択されたシーンのスクリプトが見つかりません。', 'error');
          return;
        }
        
        // 既存のブロックに新しいブロックを追加
        const updatedScript = {
          ...currentScript,
          blocks: [...currentScript.blocks, ...newBlocks]
        };
        
        const updatedScene = {
          ...currentScene,
          scripts: [updatedScript]
        };
        
        const updatedProject = {
          ...project,
          scenes: project.scenes.map(s => s.id === selectedSceneId ? updatedScene : s)
        };
        
        // プロジェクトを保存
        dataManagement.saveData(`voiscripter_project_${project.id}`, JSON.stringify(updatedProject));
        
        onProjectUpdate(updatedProject);
        onNotification(`${newBlocks.length}個のブロックを既存プロジェクト「${project.name}」に追加しました。`, 'success');
      }
    } catch (error) {
      console.error('CSVインポートエラー:', error);
      onNotification('無効な台本形式です。または台本が壊れています。', 'error');
    }
  };

  // キャラクター設定のCSVインポート
  const handleImportCharacterCSV = async (file: File) => {
    try {
      const text = await file.text();
      
      const parseCSV = (csvText: string) => {
        const lines = csvText.split(/\r?\n/).filter(line => line.trim() !== '');
        return lines.map(line => {
          const result = [];
          let current = '';
          let inQuotes = false;
          
          for (let i = 0; i < line.length; i++) {
            const char = line[i];
            
            if (char === '"') {
              if (inQuotes && line[i + 1] === '"') {
                current += '"';
                i++;
              } else {
                inQuotes = !inQuotes;
              }
            } else if (char === ',' && !inQuotes) {
              result.push(current.trim());
              current = '';
            } else {
              current += char;
            }
          }
          
          result.push(current.trim());
          return result;
        });
      };

      const rows = parseCSV(text);
      let dataRows = rows;
      if (rows.length > 0 && (rows[0][0].includes('ID') || rows[0][0].toLowerCase().includes('id'))) {
        dataRows = rows.slice(1);
      }

      const newCharacters: Character[] = [];
      const newGroups: string[] = [];

      dataRows.forEach((row, index) => {
        if (row.length >= 4) {
          const characterId = row[0]?.trim() || '';
          const characterName = row[1]?.trim() || '';
          const iconUrl = row[2]?.trim() || '';
          const characterGroup = row[3]?.trim() || 'なし';
          const backgroundColor = row[4]?.trim() || '#e5e7eb';
          const disabledProjectsStr = row[5]?.trim() || '';
          const userPresetsStr = row[6]?.trim() || '';
          const materialCreditStr = row[7]?.trim() || '';
          const extraEmotionsStr = row[8]?.trim() || '';

          let userPresets: { id: string; name: string }[] | undefined;
          if (userPresetsStr) {
            try {
              const parsed = JSON.parse(userPresetsStr);
              if (Array.isArray(parsed)) {
                userPresets = parsed.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string');
              }
            } catch {
              // 旧形式またはパース失敗時はプリセットなしとして扱う
            }
          }

          let materialCredit: MaterialCredit | undefined;
          if (materialCreditStr) {
            try {
              const parsed = JSON.parse(materialCreditStr);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                materialCredit = {
                  ...(typeof parsed.url === 'string' ? { url: parsed.url } : {}),
                  ...(typeof parsed.id === 'string' ? { id: parsed.id } : {}),
                  ...(typeof parsed.creator === 'string' ? { creator: parsed.creator } : {}),
                  ...(typeof parsed.memo === 'string' ? { memo: parsed.memo } : {})
                };
              }
            } catch {
              // 旧形式またはパース失敗時はクレジットなしとして扱う
            }
          }

          let extraEmotions: Record<string, EmotionSetting> | undefined;
          if (extraEmotionsStr) {
            try {
              const parsed = JSON.parse(extraEmotionsStr);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                extraEmotions = Object.fromEntries(
                  Object.entries(parsed)
                    .filter(([key, value]) =>
                      key !== 'normal' && value && typeof (value as EmotionSetting).iconUrl === 'string')
                    .map(([key, value]) => {
                      const setting = value as EmotionSetting;
                      return [key, {
                        iconUrl: setting.iconUrl,
                        ...(typeof setting.userPresetId === 'string' ? { userPresetId: setting.userPresetId } : {})
                      }];
                    })
                );
              }
            } catch {
              // 旧形式またはパース失敗時は表情差分なしとして扱う
            }
          }

          if (characterName) {
            const existingCharacter = characters.find(c => c.name === characterName);

            if (existingCharacter) {
              const disabledProjects = disabledProjectsStr ? disabledProjectsStr.split(';').filter(p => p.trim() !== '') : [];
              if (existingCharacter.group !== characterGroup || existingCharacter.emotions.normal.iconUrl !== iconUrl || existingCharacter.backgroundColor !== backgroundColor || existingCharacter.id !== characterId || JSON.stringify(existingCharacter.disabledProjects || []) !== JSON.stringify(disabledProjects) || (userPresets !== undefined && JSON.stringify(existingCharacter.userPresets || []) !== JSON.stringify(userPresets)) || (materialCredit !== undefined && JSON.stringify(existingCharacter.materialCredit || {}) !== JSON.stringify(materialCredit)) || (extraEmotions !== undefined && JSON.stringify(Object.fromEntries(Object.entries(existingCharacter.emotions).filter(([k]) => k !== 'normal'))) !== JSON.stringify(extraEmotions))) {
                const updatedCharacter = {
                  ...existingCharacter,
                  id: characterId,
                  group: characterGroup,
                  emotions: {
                    ...(extraEmotions !== undefined ? extraEmotions : existingCharacter.emotions),
                    normal: { ...existingCharacter.emotions.normal, iconUrl }
                  },
                  backgroundColor,
                  disabledProjects: disabledProjects,
                  ...(userPresets !== undefined ? { userPresets } : {}),
                  ...(materialCredit !== undefined ? { materialCredit } : {})
                };
                onCharactersUpdate(characters.map(char =>
                  char.name === characterName ? updatedCharacter : char
                ));
                //console.log(`「${characterName}」の設定を更新しました（characterId: ${existingCharacter.id}）`);
              }
            } else {
              if (characterGroup && characterGroup !== 'なし' && !newGroups.includes(characterGroup)) {
                newGroups.push(characterGroup);
              }

              const emotions = {
                ...(extraEmotions || {}),
                normal: { iconUrl }
              };

              const disabledProjects = disabledProjectsStr ? disabledProjectsStr.split(';').filter(p => p.trim() !== '') : [];

              newCharacters.push({
                id: characterId || Date.now().toString() + Math.random().toString(36).substr(2, 9),
                name: characterName,
                group: characterGroup,
                emotions,
                backgroundColor,
                disabledProjects: disabledProjects,
                ...(userPresets !== undefined ? { userPresets } : {}),
                ...(materialCredit !== undefined ? { materialCredit } : {})
              });
            }
          }
        }
      });

      // 新しいグループを追加（重複を除去）
      let actuallyAddedGroups: string[] = [];
      if (newGroups.length > 0) {
        const uniqueNewGroups = newGroups.filter((group, index) => newGroups.indexOf(group) === index);
        const groupsToAdd = uniqueNewGroups.filter(group => !groups.includes(group));
        actuallyAddedGroups = groupsToAdd;
        if (groupsToAdd.length > 0) {
          onGroupsUpdate([...groups, ...groupsToAdd]);
          // グループデータを保存
          dataManagement.saveData('voiscripter_groups', JSON.stringify([...groups, ...groupsToAdd]));
        }
      }

      // 新しいキャラクターを追加
      if (newCharacters.length > 0) {
        onCharactersUpdate([...characters, ...newCharacters]);
        onNotification(`${newCharacters.length}個のキャラクターをインポートしました。${actuallyAddedGroups.length > 0 ? `\n新しいグループ「${actuallyAddedGroups.join(', ')}」が追加されました。` : ''}`, 'success');
      } else {
        onNotification('キャラクター設定のインポートが完了しました。', 'success');
      }
    } catch (error) {
      console.error('キャラクター設定のCSVインポートエラー:', error);
      onNotification('キャラクター設定のCSVファイルのインポートに失敗しました。', 'error');
    }
  };

  // JSONインポート（プロジェクト/シーン）
  const handleImportJson = async (file: File) => {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      
      if (!data || typeof data !== 'object' || !Array.isArray(data.scenes) || !data.name || !data.id) {
        onNotification('無効な形式のためインポートできませんでした。', 'error');
        return;
      }
      
      const mappedScenes = data.scenes.map((scene: any) => ({
        ...scene,
        scripts: scene.scripts.map((script: any) => ({
          ...script,
          blocks: script.blocks.map((block: any) => {
            let newCharId = '';
            
            // まずIDでマッピングを試行
            if (block.characterId && characters.some(c => c.id === block.characterId)) {
              newCharId = block.characterId;
            } else if (block.characterId) {
              // IDでマッピングできない場合、キャラクター名でマッピングを試行
              const character = characters.find(c => c.name === block.characterId);
              if (character) {
                newCharId = character.id;
              }
            }
            
            return {
              ...block,
              characterId: newCharId,
            };
          })
        }))
      }));
      
      const importedProject = {
        id: data.id,
        name: data.name,
        scenes: mappedScenes
      };
      
      // プロジェクトデータを保存
      dataManagement.saveData(`voiscripter_project_${data.id}`, JSON.stringify(importedProject));
      
      // プロジェクトリストを更新
      onProjectListUpdate((prev: string[]) => {
        return prev.includes(data.id) ? prev : [...prev, data.id];
      });
      
      onProjectUpdate(importedProject);
      onSelectedSceneIdUpdate(mappedScenes[0]?.id || null);
      onProjectIdUpdate(data.id);
      onNotification('プロジェクトをインポートしました', 'success');
    } catch (e) {
      onNotification('無効な形式のためインポートできませんでした。', 'error');
    }
  };

  // 絵コンテの交換パッケージ（.vsbx）のインポート
  const handleImportStoryboardPackage = async (file: File) => {
    if (!project) {
      onNotification('プロジェクトが開かれていません。', 'error');
      return;
    }
    try {
      const content = await readStoryboardPackage(new Uint8Array(await file.arrayBuffer()));
      if (content.manifest.scenes.length === 0) {
        onNotification('パッケージにシーンがありません。', 'error');
        return;
      }
      const images = await loadPackageImages(content);
      const result = importStoryboardPackage(project, content.manifest, { characters, images });

      // 区切りの絵を先に保存する。保存できなかった絵は区切りに直接持たせる（エディタ側と同じ扱い）
      const projectStorageId = project.id || 'default';
      // 消えた区切りと、絵がなくなった区切りの古い絵を消す
      for (const report of result.scenes) {
        const before = project.scenes.find(s => s.id === report.sceneId)?.scripts[0];
        const after = result.project.scenes.find(s => s.id === report.sceneId)?.scripts[0];
        if (!before || !after) continue;
        for (const segment of before.storySegments ?? []) {
          if (!segment.imageRef?.assetId) continue;
          const next = after.storySegments?.find(s => s.id === segment.id);
          if (!next || !next.imageRef) await removeStoryPanelAsset(projectStorageId, before.id, segment.id);
        }
      }
      const failed = new Map<string, typeof result.imageWrites[number]>();
      for (const write of result.imageWrites) {
        const saved = await saveStoryPanelAsset(projectStorageId, write.scriptId, write.segmentId, write.image);
        if (!saved) failed.set(`${write.scriptId}/${write.segmentId}`, write);
      }
      const updatedProject: Project = failed.size === 0 ? result.project : {
        ...result.project,
        scenes: result.project.scenes.map(scene => ({
          ...scene,
          scripts: scene.scripts.map(script => ({
            ...script,
            storySegments: script.storySegments?.map(segment => {
              const write = failed.get(`${script.id}/${segment.id}`);
              return write ? { ...segment, imageRef: undefined, image: write.image } : segment;
            })
          }))
        }))
      };

      dataManagement.saveData(`voiscripter_project_${project.id}`, JSON.stringify(updatedProject));
      onProjectUpdate(updatedProject);
      const firstSceneId = result.scenes[0]?.sceneId;
      if (firstSceneId) onSelectedSceneIdUpdate(firstSceneId);
      onNotification(summarizeStoryboardImport(result), 'success');
    } catch (error) {
      if (error instanceof StoryboardPackageError) {
        // 形式違いなど、利用者に伝えれば足りるもの
        onNotification(error.message, 'error');
        return;
      }
      console.error('絵コンテのパッケージのインポートエラー:', error);
      onNotification('絵コンテのパッケージを読み込めませんでした。', 'error');
    }
  };

  // VoiScripterBoard との共用ファイル（.vsbx）のエクスポート（全シーン）
  const handleExportStoryboardPackage = async () => {
    if (!project) {
      onNotification('プロジェクトが開かれていません。', 'error');
      return;
    }
    try {
      const projectStorageId = project.id || 'default';
      // 区切りの絵を読み込む（保存先のアセットか、区切りに直接持っている絵）
      const images = new Map<string, PackageImage>();
      for (const scene of project.scenes) {
        const script = scene.scripts[0];
        if (!script) continue;
        for (const segment of script.storySegments ?? []) {
          const stored = segment.imageRef?.assetId
            ? await loadStoryPanelAsset(projectStorageId, script.id, segment.id)
            : null;
          const dataUrl = stored?.dataUrl ?? segment.image?.dataUrl;
          if (!dataUrl) continue;
          const image = await toPackageImage(dataUrl);
          if (image) images.set(`${script.id}/${segment.id}`, image);
        }
      }

      const { manifest, files } = buildStoryboardPackage(project, {
        characters,
        appVersion: packageJson.version,
        imageFor: (scriptId, segment) => images.get(`${scriptId}/${segment.id}`) ?? null
      });
      const bytes = writeStoryboardPackage(manifest, files);
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${project.name || 'project'}.vsbx`;
      a.click();
      URL.revokeObjectURL(url);
      const cutCount = manifest.scenes.reduce((n, scene) => n + scene.cuts.length, 0);
      onNotification(`VoiScripterBoard との共用ファイルをエクスポートしました（${manifest.scenes.length}シーン・カット${cutCount}件・絵${images.size}枚）`, 'success');
    } catch (error) {
      console.error('共用ファイル（.vsbx）のエクスポートエラー:', error);
      onNotification('共用ファイル（.vsbx）をエクスポートできませんでした。', 'error');
    }
  };

  // プロジェクトのJSONエクスポート
  const handleExportProjectJson = () => {
    const json = JSON.stringify(project, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name || 'project'}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotification('プロジェクトをエクスポートしました', 'success');
  };

  // シーン単位でCSVエクスポート
  const handleExportSceneCSV = async (
    sceneIds: string[],
    exportType: 'full' | 'serif-only',
    includeTogaki: boolean,
    selectedOnly: boolean,
    fileFormat?: 'csv' | 'txt',
    includeUserPreset?: boolean
  ) => {
    sceneIds.forEach(async (sceneId) => {
      const scene = project.scenes.find(s => s.id === sceneId);
      if (!scene || scene.scripts.length === 0) {
        onNotification('シーンが見つかりません', 'error');
        return;
      }

      const script = scene.scripts[0];
      let targetBlocks = script.blocks;
      if (selectedOnly && selectedBlockIds.length > 0) {
        targetBlocks = script.blocks.filter(block => selectedBlockIds.includes(block.id));
      }

      if (!targetBlocks || targetBlocks.length === 0) {
        onNotification('エクスポート対象のブロックがありません', 'info');
        return;
      }

      let rows: string[][] = [];
      if (exportType === 'full') {
        rows = targetBlocks
          .filter(block => includeTogaki ? true : block.characterId)
          .map(block => {
            if (!block.characterId) {
              const row = ['ト書き', block.text.replace(/\n/g, '\\n')];
              if (includeUserPreset) row.push('');
              return row;
            }
            const char = characters.find(c => c.id === block.characterId);
            const row = [char ? char.name : '', block.text.replace(/\n/g, '\\n')];
            if (includeUserPreset) row.push(getPresetName(block));
            return row;
          });
      } else if (exportType === 'serif-only') {
        rows = targetBlocks
          .filter(block => includeTogaki ? true : block.characterId)
          .map(block => [block.text.replace(/\n/g, '\\n')]);
      }
      
      if (!rows || rows.length === 0) {
        onNotification('エクスポート対象のデータがありません', 'info');
        return;
      }
      
      const csv = encodeCSV(rows);
      const extension = fileFormat === 'txt' ? 'txt' : 'csv';
      const filename = `${project.name || 'project'}_${scene.name}_${exportType}.${extension}`;
      
      if (window.electronAPI) {
        try {
          await window.electronAPI.saveCSVFile(filename, csv);
          onNotification(`${extension.toUpperCase()}ファイルを保存しました`, 'success');
        } catch (error) {
          onNotification(`${extension.toUpperCase()}ファイルの保存に失敗しました`, 'error');
        }
      } else {
        const mimeType = fileFormat === 'txt' ? 'text/plain;charset=utf-8;' : 'text/csv;charset=utf-8;';
        const blob = new Blob([csv], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        onNotification(`${extension.toUpperCase()}ファイルをダウンロードしました`, 'success');
      }
    });
  };

  // プリセット名+区切り文字形式エクスポート（VOICEROID・A.I.VOICE向け）
  const handleExportPresetSeparator = async (
    separator: string,
    includeTogaki: boolean,
    selectedOnly: boolean,
    fileFormat: 'csv' | 'txt',
    useGroupExport: boolean,
    selectedGroups: string[],
    useSceneExport: boolean,
    sceneIds: string[]
  ) => {
    const sep = separator || '＞';

    const buildLines = (blocks: typeof project.scenes[0]['scripts'][0]['blocks']): string[] => {
      let targetBlocks = blocks;
      if (selectedOnly && selectedBlockIds.length > 0) {
        targetBlocks = blocks.filter(block => selectedBlockIds.includes(block.id));
      }
      return targetBlocks
        .filter(block => includeTogaki ? true : block.characterId)
        .map(block => {
          const text = block.text.replace(/\n/g, '\\n');
          if (!block.characterId) {
            return text;
          }
          const presetName = getPresetName(block);
          if (presetName) {
            return `${presetName}${sep}${text}`;
          }
          const char = characters.find(c => c.id === block.characterId);
          return char ? `${char.name}${sep}${text}` : text;
        });
    };

    const saveFile = async (filename: string, content: string) => {
      const extension = fileFormat === 'csv' ? 'csv' : 'txt';
      const finalName = filename.endsWith(`.${extension}`) ? filename : `${filename}.${extension}`;
      if (window.electronAPI) {
        try {
          await window.electronAPI.saveCSVFile(finalName, content);
        } catch (error) {
          onNotification('ファイルの保存に失敗しました。', 'error');
        }
      } else {
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = finalName;
        a.click();
        URL.revokeObjectURL(url);
      }
    };

    const extension = fileFormat === 'csv' ? 'csv' : 'txt';

    if (useSceneExport && sceneIds.length > 0) {
      // シーン単位エクスポート
      if (useGroupExport && selectedGroups.length > 0) {
        for (const scene of project.scenes.filter(s => sceneIds.includes(s.id))) {
          for (const group of selectedGroups) {
            const groupCharIds = characters.filter(c => c.group === group).map(c => c.id);
            const blocks = scene.scripts[0]?.blocks.filter(b => b.characterId && groupCharIds.includes(b.characterId)) || [];
            const lines = buildLines(blocks);
            if (lines.length === 0) continue;
            await saveFile(`${project.name || 'project'}_${scene.name}_${group}.${extension}`, lines.join('\r\n'));
          }
        }
      } else {
        for (const scene of project.scenes.filter(s => sceneIds.includes(s.id))) {
          const blocks = scene.scripts[0]?.blocks || [];
          const lines = buildLines(blocks);
          if (lines.length === 0) continue;
          await saveFile(`${project.name || 'project'}_${scene.name}.${extension}`, lines.join('\r\n'));
        }
      }
    } else if (useGroupExport && selectedGroups.length > 0) {
      // グループ単位エクスポート（全シーン）
      for (const group of selectedGroups) {
        const groupCharIds = characters.filter(c => c.group === group).map(c => c.id);
        const blocks = project.scenes.flatMap(s => (s.scripts[0]?.blocks || []).filter(b => b.characterId && groupCharIds.includes(b.characterId)));
        const lines = buildLines(blocks);
        if (lines.length === 0) continue;
        await saveFile(`${project.name || 'project'}_all_scenes_${group}.${extension}`, lines.join('\r\n'));
      }
    } else {
      // 全シーンまとめてエクスポート
      const allBlocks = project.scenes.flatMap(scene => scene.scripts[0]?.blocks || []);
      const lines = buildLines(allBlocks);
      await saveFile(`${project.name || 'project'}_all_scenes.${extension}`, lines.join('\r\n'));
    }
  };

  return {
    handleExportCSV,
    handleExportSerifOnly,
    handleExportByGroups,
    handleExportCharacterCSV,
    handleExportToClipboard,
    handleImportCSV,
    handleImportCharacterCSV,
    handleImportJson,
    handleImportStoryboardPackage,
    handleExportProjectJson,
    handleExportStoryboardPackage,
    handleExportSceneCSV,
    handleExportPresetSeparator
  };
};
