// Body parts with fixed coordinates (normalized 0-1)
export const BODY_PARTS_WITH_COORDS: Record<string, { x: number; y: number; label: string }> = {
  'Head': { x: 0.5, y: 0.1, label: 'Head' },
  'Neck': { x: 0.5, y: 0.15, label: 'Neck' },
  'Left Shoulder': { x: 0.3, y: 0.2, label: 'Left Shoulder' },
  'Right Shoulder': { x: 0.7, y: 0.2, label: 'Right Shoulder' },
  'Chest': { x: 0.5, y: 0.25, label: 'Chest' },
  'Upper Back': { x: 0.5, y: 0.25, label: 'Upper Back' },
  'Left Elbow': { x: 0.2, y: 0.35, label: 'Left Elbow' },
  'Right Elbow': { x: 0.8, y: 0.35, label: 'Right Elbow' },
  'Left Wrist': { x: 0.15, y: 0.45, label: 'Left Wrist' },
  'Right Wrist': { x: 0.85, y: 0.45, label: 'Right Wrist' },
  'Left Hand': { x: 0.1, y: 0.5, label: 'Left Hand' },
  'Right Hand': { x: 0.9, y: 0.5, label: 'Right Hand' },
  'Abdomen': { x: 0.5, y: 0.4, label: 'Abdomen' },
  'Lower Back': { x: 0.5, y: 0.45, label: 'Lower Back' },
  'Hips': { x: 0.5, y: 0.5, label: 'Hips' },
  'Left Thigh': { x: 0.4, y: 0.6, label: 'Left Thigh' },
  'Right Thigh': { x: 0.6, y: 0.6, label: 'Right Thigh' },
  'Left Knee': { x: 0.4, y: 0.7, label: 'Left Knee' },
  'Right Knee': { x: 0.6, y: 0.7, label: 'Right Knee' },
  'Left Shin': { x: 0.4, y: 0.8, label: 'Left Shin' },
  'Right Shin': { x: 0.6, y: 0.8, label: 'Right Shin' },
  'Left Ankle': { x: 0.4, y: 0.9, label: 'Left Ankle' },
  'Right Ankle': { x: 0.6, y: 0.9, label: 'Right Ankle' },
  'Left Foot': { x: 0.4, y: 0.95, label: 'Left Foot' },
  'Right Foot': { x: 0.6, y: 0.95, label: 'Right Foot' },
};

// Body parts organized by region for display
export const BODY_PARTS = {
  head: ['Head', 'Neck'],
  upperBody: ['Left Shoulder', 'Right Shoulder', 'Chest', 'Upper Back'],
  arms: ['Left Elbow', 'Right Elbow', 'Left Wrist', 'Right Wrist', 'Left Hand', 'Right Hand'],
  core: ['Abdomen', 'Lower Back', 'Hips'],
  legs: ['Left Thigh', 'Right Thigh', 'Left Knee', 'Right Knee', 'Left Shin', 'Right Shin'],
  feet: ['Left Ankle', 'Right Ankle', 'Left Foot', 'Right Foot'],
};
