import {
  isElbowArrow,
  closePolygonSlit,
  encodePolygonWithHole,
  getPolygonWithHole,
  isLinearElement,
  isLineElement,
  isValidPolygon,
  LinearElementEditor,
} from "@excalidraw/element";
import { pointFrom } from "@excalidraw/math";

import { arrayToMap, invariant } from "@excalidraw/common";

import {
  toggleLinePolygonState,
  CaptureUpdateAction,
} from "@excalidraw/element";

import type { LocalPoint } from "@excalidraw/math";

import type {
  ExcalidrawLinearElement,
  ExcalidrawLineElement,
} from "@excalidraw/element/types";

import { DEFAULT_CATEGORIES } from "../components/CommandPalette/CommandPalette";
import { IconButton } from "../components/IconButton";
import { lineEditorIcon, polygonIcon } from "../components/icons";
import { t } from "../i18n";

import { newElementWith } from "../../element/src/mutateElement";

import { register } from "./register";

import type { AppClassProperties, AppState } from "../types";

export const actionToggleLinearEditor = register({
  name: "toggleLinearEditor",
  category: DEFAULT_CATEGORIES.elements,
  label: (elements, appState, app) => {
    const selectedElement = app.scene.getSelectedElements({
      selectedElementIds: appState.selectedElementIds,
    })[0] as ExcalidrawLinearElement | undefined;

    return selectedElement?.type === "arrow"
      ? "labels.lineEditor.editArrow"
      : "labels.lineEditor.edit";
  },
  keywords: ["line"],
  trackEvent: {
    category: "element",
  },
  predicate: (elements, appState, _, app) => {
    const selectedElements = app.scene.getSelectedElements(appState);
    if (
      !appState.selectedLinearElement?.isEditing &&
      selectedElements.length === 1 &&
      isLinearElement(selectedElements[0]) &&
      !isElbowArrow(selectedElements[0])
    ) {
      return true;
    }
    return false;
  },
  perform(elements, appState, _, app) {
    invariant(
      appState.selectedLinearElement,
      "No selected linear element found",
    );

    const selectedElement = app.scene.getElement(
      appState.selectedLinearElement.elementId,
    ) as ExcalidrawLinearElement | null;

    invariant(selectedElement, "No selected element found");

    const selectedLinearElement = {
      ...appState.selectedLinearElement,
      isEditing: !appState.selectedLinearElement.isEditing,
    };

    return {
      appState: {
        ...appState,
        selectedLinearElement,
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    };
  },
  PanelComponent: ({ appState, updateData, app }) => {
    const selectedElement = app.scene.getSelectedElements({
      selectedElementIds: appState.selectedElementIds,
    })[0] as ExcalidrawLinearElement;

    if (!selectedElement) {
      return null;
    }

    const label = t(
      selectedElement.type === "arrow"
        ? "labels.lineEditor.editArrow"
        : "labels.lineEditor.edit",
    );
    return (
      <IconButton
        type="button"
        icon={lineEditorIcon}
        title={label}
        aria-label={label}
        onClick={() => updateData(null)}
      />
    );
  },
});

export const actionTogglePolygon = register({
  name: "togglePolygon",
  category: DEFAULT_CATEGORIES.elements,
  icon: polygonIcon,
  keywords: ["loop"],
  label: (elements, appState, app) => {
    const selectedElements = app.scene.getSelectedElements({
      selectedElementIds: appState.selectedElementIds,
    });

    const allPolygons = !selectedElements.some(
      (element) => !isLineElement(element) || !element.polygon,
    );

    return allPolygons
      ? "labels.polygon.breakPolygon"
      : "labels.polygon.convertToPolygon";
  },
  trackEvent: {
    category: "element",
  },
  predicate: (elements, appState, _, app) => {
    const selectedElements = app.scene.getSelectedElements({
      selectedElementIds: appState.selectedElementIds,
    });

    return (
      selectedElements.length > 0 &&
      selectedElements.every(
        (element) => isLineElement(element) && element.points.length >= 4,
      )
    );
  },
  perform(elements, appState, _, app) {
    const selectedElements = app.scene.getSelectedElements(appState);

    if (selectedElements.some((element) => !isLineElement(element))) {
      return false;
    }

    const targetElements = selectedElements as ExcalidrawLineElement[];

    // if one element not a polygon, convert all to polygon
    const nextPolygonState = targetElements.some((element) => !element.polygon);

    const targetElementsMap = arrayToMap(targetElements);

    return {
      elements: elements.map((element) => {
        if (!targetElementsMap.has(element.id) || !isLineElement(element)) {
          return element;
        }

        return newElementWith(element, {
          backgroundColor: nextPolygonState
            ? element.backgroundColor
            : "transparent",
          ...toggleLinePolygonState(element, nextPolygonState),
        });
      }),
      appState,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    };
  },
  PanelComponent: ({ appState, updateData, app }) => {
    const selectedElements = app.scene.getSelectedElements({
      selectedElementIds: appState.selectedElementIds,
    });

    if (
      selectedElements.length === 0 ||
      selectedElements.some(
        (element) =>
          !isLineElement(element) ||
          // only show polygon button if every selected element is already
          // a polygon, effectively showing this button only to allow for
          // disabling the polygon state
          !element.polygon ||
          element.points.length < 3,
      )
    ) {
      return null;
    }

    const allPolygon = selectedElements.every(
      (element) => isLineElement(element) && element.polygon,
    );

    const label = t(
      allPolygon
        ? "labels.polygon.breakPolygon"
        : "labels.polygon.convertToPolygon",
    );

    return (
      <IconButton
        type="toggle"
        icon={polygonIcon}
        title={label}
        aria-label={label}
        checked={allPolygon}
        onSelect={() => updateData(null)}
        style={{ marginLeft: "auto" }}
      />
    );
  },
});

const mergeVertexRuns = (
  vertices: readonly LocalPoint[],
  selected: ReadonlySet<number>,
  closed: boolean,
) => {
  if (selected.size < 2 || selected.size === vertices.length) {
    return null;
  }

  const points: LocalPoint[] = [];
  const selectedPointsIndices: number[] = [];

  vertices.forEach((vertex, index) => {
    if (!selected.has(index)) {
      points.push(vertex);
      return;
    }

    const previous = index === 0 && closed ? vertices.length - 1 : index - 1;
    if (selected.has(previous)) {
      return;
    }

    let x = vertex[0];
    let y = vertex[1];
    let count = 1;
    let next = index + 1;
    if (closed) {
      next %= vertices.length;
    }

    while (next < vertices.length && selected.has(next)) {
      x += vertices[next][0];
      y += vertices[next][1];
      count++;
      next = closed ? (next + 1) % vertices.length : next + 1;
    }

    if (count === 1) {
      points.push(vertex);
    } else {
      selectedPointsIndices.push(points.length);
      points.push(pointFrom<LocalPoint>(x / count, y / count));
    }
  });

  if (!selectedPointsIndices.length || points.length < (closed ? 3 : 2)) {
    return null;
  }

  return { points, selectedPointsIndices };
};

const getVertexMerge = (
  appState: Readonly<AppState>,
  app: AppClassProperties,
) => {
  const editor = appState.selectedLinearElement;
  if (
    appState.viewModeEnabled ||
    !editor?.isEditing ||
    editor.isDragging ||
    editor.lastUncommittedPoint ||
    !editor.selectedPointsIndices ||
    editor.selectedPointsIndices.length < 2
  ) {
    return null;
  }

  const element = app.scene.getNonDeletedElement(editor.elementId);
  if (!element || !isLineElement(element) || element.locked) {
    return null;
  }

  const closed = element.polygon || isValidPolygon(element.points);
  const vertices = closed ? element.points.slice(0, -1) : element.points;
  const selected = new Set(
    editor.selectedPointsIndices
      .map((index) => (closed && index === vertices.length ? 0 : index))
      .filter((index) => index >= 0 && index < vertices.length),
  );

  const contours = getPolygonWithHole(element.points);
  if (contours) {
    const outerSelection = new Set<number>();
    const holeSelection = new Set<number>();
    for (const index of selected) {
      if (index < contours.holeStart) {
        outerSelection.add(index === contours.outerEnd ? 0 : index);
      } else {
        holeSelection.add(
          index === contours.holeEnd ? 0 : index - contours.holeStart,
        );
      }
    }

    const outer = contours.outer.slice(0, -1);
    const hole = contours.hole.slice(0, -1);
    const outerMerge = mergeVertexRuns(outer, outerSelection, true);
    const holeMerge = mergeVertexRuns(hole, holeSelection, true);
    if (!outerMerge && !holeMerge) {
      return null;
    }

    const nextOuter = outerMerge?.points ?? outer;
    return {
      editor,
      element,
      points: encodePolygonWithHole(nextOuter, holeMerge?.points ?? hole),
      selectedPointsIndices: [
        ...(outerMerge?.selectedPointsIndices ?? []),
        ...(holeMerge?.selectedPointsIndices ?? []).map(
          (index) => index + nextOuter.length + 1,
        ),
      ],
    };
  }

  const closedSlit = closed ? closePolygonSlit(vertices, selected) : null;
  if (closedSlit) {
    return {
      editor,
      element,
      points: closedSlit.points,
      selectedPointsIndices:
        closedSlit.capIndex === 0
          ? [0, closedSlit.points.length - 1]
          : [closedSlit.capIndex],
      preserveStroke: true,
    };
  }

  const merge = mergeVertexRuns(vertices, selected, closed);
  if (!merge) {
    return null;
  }
  const { points, selectedPointsIndices } = merge;

  if (closed) {
    if (selectedPointsIndices[0] === 0) {
      selectedPointsIndices.push(points.length);
    }
    points.push(points[0]);
  }

  return { editor, element, points, selectedPointsIndices };
};

export const actionMergeVertices = register({
  name: "mergeVertices",
  label: "labels.lineEditor.mergeVertices",
  trackEvent: false,
  predicate: (_elements, appState, _props, app) =>
    !!getVertexMerge(appState, app),
  perform(elements, appState, _formData, app) {
    const merge = getVertexMerge(appState, app);
    if (!merge) {
      return false;
    }

    LinearElementEditor.replacePoints(merge.element, app.scene, merge.points, {
      preserveStroke: merge.preserveStroke,
    });

    return {
      elements,
      appState: {
        selectedLinearElement: {
          ...merge.editor,
          selectedPointsIndices: merge.selectedPointsIndices,
          hoverPointIndex: -1,
          segmentMidPointHoveredCoords: null,
        },
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    };
  },
});
