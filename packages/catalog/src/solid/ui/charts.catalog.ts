import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    BarChart: {
      description: "Configured Chart.js bar-chart canvas component.",
      guidance:
        "Supply Chart.js data; the component registers bar primitives and manages chart creation, updates, resizing, and disposal. When no dataset, options entry or options.elements entry sets a color, each dataset takes the next tag palette color. Set colors to one palette hue per label (blue, green, amber, purple, teal, orange, pink, red or gray), such as an enum field's value colors, to color each bar by its label; a dataset's own colors win. Palette colors come from the theme's tag tokens and repaint on a theme change. Set valueLabels to show each bar's value as page text at the bar's end, such as the number of tickets above each priority's bar.",
      relatedExports: ["Chart"],
      section: "Charts",
      directoryOrder: 1,
    },
    BubbleChart: {
      description: "Configured Chart.js bubble-chart canvas component.",
      guidance:
        "Supply Chart.js bubble data; the component manages the chart lifecycle and external tooltip. When no dataset, options entry or options.elements entry sets a color, each dataset takes the next tag palette color. Palette colors come from the theme's tag tokens and repaint on a theme change.",
      relatedExports: ["Chart"],
      section: "Charts",
      directoryOrder: 5,
    },
    Chart: {
      description: "Generic Chart.js canvas component selected by chart type.",
      guidance:
        'Supply a Chart.js type and data. The chart fills a box 300 px tall unless class sets a height. Option strings of the form var(--name), such as color: "var(--primary)", read that theme variable and follow a theme change. The component creates after settlement, updates reactively, resizes, and destroys the chart on cleanup. When no dataset, options entry or options.elements entry sets a color, a pie, doughnut or polar-area chart colors segments by position and other types each dataset with the next tag palette color. colors, one palette hue per label, applies to bar, pie, doughnut and polar-area types. Palette colors come from the theme\'s tag tokens and repaint on a theme change.',
      relatedExports: ["BarChart", "BubbleChart", "DonutChart", "LineChart"],
      section: "Charts",
      directoryOrder: 0,
    },
    DonutChart: {
      description: "Configured Chart.js doughnut-chart canvas component.",
      guidance:
        "Supply Chart.js doughnut data; the component manages chart lifecycle and external tooltip. When no dataset, options entry or options.elements entry sets a color, each segment takes the next tag palette color by position. Set colors to one palette hue per label, such as an enum field's value colors, to choose segment colors; a dataset's own colors win. Palette colors come from the theme's tag tokens and repaint on a theme change.",
      relatedExports: ["Chart"],
      section: "Charts",
      directoryOrder: 4,
    },
    LineChart: {
      description: "Configured Chart.js line-chart canvas component.",
      guidance:
        "Supply Chart.js line data; the component registers line primitives and manages chart lifecycle. When no dataset, options entry or options.elements entry sets a color, each dataset's line and points take the next tag palette color. Palette colors come from the theme's tag tokens and repaint on a theme change.",
      relatedExports: ["Chart"],
      section: "Charts",
      directoryOrder: 2,
    },
    PieChart: {
      description: "Configured Chart.js pie-chart canvas component.",
      guidance:
        "Supply Chart.js pie data; the component manages chart creation, updates, resizing, external tooltip, and disposal. When no dataset, options entry or options.elements entry sets a color, each segment takes the next tag palette color by position. Set colors to one palette hue per label, such as an enum field's value colors, to choose segment colors; a dataset's own colors win. Palette colors come from the theme's tag tokens and repaint on a theme change.",
      relatedEntries: ["component/chart"],
      section: "Charts",
      directoryOrder: 3,
    },
    PolarAreaChart: {
      description: "Configured Chart.js polar-area canvas component.",
      guidance:
        "Supply Chart.js polar-area data; the component manages the chart lifecycle and external tooltip. When no dataset, options entry or options.elements entry sets a color, each segment takes the next tag palette color by position; colors sets one palette hue per label. Palette colors come from the theme's tag tokens and repaint on a theme change.",
      relatedEntries: ["component/chart"],
      section: "Charts",
      directoryOrder: 6,
    },
    RadarChart: {
      description: "Configured Chart.js radar-chart canvas component.",
      guidance:
        "Supply Chart.js radar data; the component manages the chart lifecycle and external tooltip. When no dataset, options entry or options.elements entry sets a color, each dataset takes the next tag palette color. Palette colors come from the theme's tag tokens and repaint on a theme change.",
      relatedEntries: ["component/chart"],
      section: "Charts",
      directoryOrder: 7,
    },
    ScatterChart: {
      description: "Configured Chart.js scatter-chart canvas component.",
      guidance:
        "Supply Chart.js scatter data; the component manages chart creation, reactive updates, resizing, external tooltip, and disposal. When no dataset, options entry or options.elements entry sets a color, each dataset takes the next tag palette color. Palette colors come from the theme's tag tokens and repaint on a theme change.",
      relatedEntries: ["component/chart"],
      section: "Charts",
      directoryOrder: 8,
    },
  },
});
