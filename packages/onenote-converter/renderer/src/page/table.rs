use crate::page::Renderer;
use crate::page::outline::flatten_outline_items;
use crate::utils::{AttributeSet, StyleSet, px};
use color_eyre::Result;
use parser::contents::{OutlineItem, Table, TableCell};

impl<'a> Renderer<'a> {
    pub(crate) fn render_table(&mut self, table: &Table) -> Result<String> {
        let mut content = String::new();
        let mut styles = StyleSet::new();
        styles.set("border-collapse", "collapse".to_string());

        if table.borders_visible() {
            styles.set("border", "1pt solid #A3A3A3".to_string());
        }

        let mut attributes = AttributeSet::new();
        attributes.set("style", styles.to_string());
        attributes.set("cellspacing", "0".to_string());
        attributes.set("cellpadding", "0".to_string());

        if table.borders_visible() {
            attributes.set("border", "1".to_string());
        }

        content.push_str(&format!("<table {}>", attributes));

        let locked_cols = calc_locked_cols(table.cols_locked(), table.cols());

        let mut col_widths = table.col_widths().to_vec();
        col_widths.extend(vec![0.0; table.cols() as usize - col_widths.len()]);
        let col_widths = &*col_widths;

        for row in table.contents() {
            content.push_str("<tr>");

            assert_eq!(row.contents().len(), col_widths.len());

            let cells = row
                .contents()
                .iter()
                .zip(col_widths.iter().copied())
                .zip(locked_cols.iter().copied())
                .map(|((cell, width), locked)| {
                    if locked {
                        (cell, Some(width))
                    } else {
                        (cell, None)
                    }
                });

            for (cell, width) in cells {
                self.render_table_cell(&mut content, cell, width)?;
            }

            content.push_str("</tr>");
        }

        content.push_str("</table>");

        Ok(self.render_with_note_tags(table.note_tags(), content))
    }

    fn render_table_cell(
        &mut self,
        contents: &mut String,
        cell: &TableCell,
        width: Option<f32>,
    ) -> Result<()> {
        let mut styles = StyleSet::new();
        styles.set("padding", "2pt".to_string());
        styles.set("vertical-align", "top".to_string());
        styles.set("min-width", px(1.0));

        if let Some(width) = width {
            styles.set("width", px(width));
        }

        if let Some(color) = cell.background_color() {
            styles.set(
                "background",
                format!("rgb({}, {}, {})", color.r(), color.g(), color.b()),
            )
        }

        let mut attrs = AttributeSet::new();
        attrs.set("style", styles.to_string());

        contents.push_str(&format!("<td {}>", attrs));

        let cell_level = self.table_cell_level(cell.contents());

        let elements = flatten_outline_items(cell.contents(), 0, cell_level);
        contents.push_str(&self.render_list(elements, cell.outline_indent_distance().value())?);

        contents.push_str("</td>");

        Ok(())
    }

    fn table_cell_level(&self, items: &[OutlineItem]) -> u8 {
        let needs_nesting =
            flatten_outline_items(items, 0, 0).any(|(element, _, _)| self.is_list(element));

        if needs_nesting { 2 } else { 1 }
    }
}

fn calc_locked_cols(data: &[u8], count: u32) -> Vec<bool> {
    if data.is_empty() {
        return vec![false; count as usize];
    }

    (0..count)
        .map(|i| data[i as usize / 8] & (1 << (i % 8)) == 1)
        .collect()
}
